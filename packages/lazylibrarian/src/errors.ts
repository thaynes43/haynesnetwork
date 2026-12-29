// ADR-055 / DESIGN-028 (PLAN-044) — typed error taxonomy for the LazyLibrarian client. Messages never
// contain the API key: the key travels only as the `apikey` query param the http layer appends, and is
// never interpolated into an error string (mirrors the @hnet/plex / @hnet/arr discipline). The url in an
// error is the redacted command URL (apikey stripped — see @hnet/redact).
import { redactCause, redactSecrets, redactUrl } from '@hnet/redact';

/** Base class — lets callers `catch (e) { if (e instanceof LazyLibrarianError) … }`. */
export class LazyLibrarianError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    // DESIGN-049 D-01 — whatever a subclass puts in, neither the message nor the original error keeps a credential.
    super(redactSecrets(message), redactCause(options));
    this.name = new.target.name;
  }
}

/** assertLazyLibrarianEnv failed — names the missing variables, never their values. */
export class LazyLibrarianConfigError extends LazyLibrarianError {
  readonly code = 'LAZYLIBRARIAN_CONFIG_MISSING' as const;
  constructor(readonly missing: readonly string[]) {
    super(`missing required LazyLibrarian environment variables: ${missing.join(', ')}`);
  }
}

/** Non-2xx response from the LazyLibrarian API. */
export class LazyLibrarianHttpError extends LazyLibrarianError {
  readonly code = 'LAZYLIBRARIAN_HTTP_ERROR' as const;
  readonly url: string;
  readonly bodySnippet?: string;
  constructor(
    readonly status: number,
    readonly cmd: string,
    url: string,
    bodySnippet?: string,
  ) {
    super(`LazyLibrarian ${cmd} → HTTP ${status}${bodySnippet ? ` — ${bodySnippet}` : ''}`);
    this.url = redactUrl(url);
    this.bodySnippet = bodySnippet === undefined ? undefined : redactSecrets(bodySnippet);
  }
}

/** A network-level failure below the HTTP layer (DNS/refused/reset). The original rides as `cause`. */
export class LazyLibrarianNetworkError extends LazyLibrarianError {
  readonly code = 'LAZYLIBRARIAN_NETWORK_ERROR' as const;
  readonly url: string;
  constructor(
    readonly cmd: string,
    url: string,
    options?: { cause?: unknown },
  ) {
    super(`LazyLibrarian ${cmd} → network request failed (host unreachable, refused, or DNS)`, options);
    this.url = redactUrl(url);
  }
}

/** The request exceeded the client timeout (aborted). */
export class LazyLibrarianTimeoutError extends LazyLibrarianError {
  readonly code = 'LAZYLIBRARIAN_TIMEOUT' as const;
  readonly url: string;
  constructor(
    readonly cmd: string,
    url: string,
    readonly timeoutMs: number,
  ) {
    super(`LazyLibrarian ${cmd} → timed out after ${timeoutMs}ms`);
    this.url = redactUrl(url);
  }
}

/** A 2xx response body failed its zod schema — upstream drift (ACL boundary). */
export class LazyLibrarianParseError extends LazyLibrarianError {
  readonly code = 'LAZYLIBRARIAN_PARSE_ERROR' as const;
  readonly url: string;
  readonly issues: readonly string[];
  constructor(
    readonly cmd: string,
    url: string,
    issues: readonly string[],
  ) {
    super(
      `LazyLibrarian ${cmd} → response failed shape validation (upstream schema drift?): ` +
        issues.slice(0, 5).join('; '),
    );
    this.url = redactUrl(url);
    this.issues = issues.map((i) => redactSecrets(i));
  }
}
