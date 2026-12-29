// ADR-056 (PLAN-046 — Kapowarr comics acquisition) — the typed error taxonomy for the Kapowarr client.
// Messages NEVER contain the API key: the key travels only as the `api_key` query param the http layer
// appends, and is never interpolated into an error string (the @hnet/lazylibrarian / @hnet/plex / @hnet/arr
// discipline). The url in an error is the redacted command URL (api_key stripped — see @hnet/redact).
import { redactCause, redactSecrets, redactUrl } from '@hnet/redact';

/** Base class — lets callers `catch (e) { if (e instanceof KapowarrError) … }`. */
export class KapowarrError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    // DESIGN-049 D-01 — whatever a subclass puts in, neither the message nor the original error keeps a credential.
    super(redactSecrets(message), redactCause(options));
    this.name = new.target.name;
  }
}

/** assertKapowarrEnv failed — names the missing variables, never their values. */
export class KapowarrConfigError extends KapowarrError {
  readonly code = 'KAPOWARR_CONFIG_MISSING' as const;
  constructor(readonly missing: readonly string[]) {
    super(`missing required Kapowarr environment variables: ${missing.join(', ')}`);
  }
}

/** Non-2xx response from the Kapowarr API (path + status; body snippet, key-free). */
export class KapowarrHttpError extends KapowarrError {
  readonly code = 'KAPOWARR_HTTP_ERROR' as const;
  readonly url: string;
  readonly bodySnippet?: string;
  constructor(
    readonly status: number,
    readonly path: string,
    url: string,
    bodySnippet?: string,
  ) {
    super(`Kapowarr ${path} → HTTP ${status}${bodySnippet ? ` — ${bodySnippet}` : ''}`);
    this.url = redactUrl(url);
    this.bodySnippet = bodySnippet === undefined ? undefined : redactSecrets(bodySnippet);
  }
}

/** A network-level failure below the HTTP layer (DNS/refused/reset). The original rides as `cause`. */
export class KapowarrNetworkError extends KapowarrError {
  readonly code = 'KAPOWARR_NETWORK_ERROR' as const;
  readonly url: string;
  constructor(
    readonly path: string,
    url: string,
    options?: { cause?: unknown },
  ) {
    super(`Kapowarr ${path} → network request failed (host unreachable, refused, or DNS)`, options);
    this.url = redactUrl(url);
  }
}

/** The request exceeded the client timeout (aborted). */
export class KapowarrTimeoutError extends KapowarrError {
  readonly code = 'KAPOWARR_TIMEOUT' as const;
  readonly url: string;
  constructor(
    readonly path: string,
    url: string,
    readonly timeoutMs: number,
  ) {
    super(`Kapowarr ${path} → timed out after ${timeoutMs}ms`);
    this.url = redactUrl(url);
  }
}

/**
 * A 2xx body failed its zod schema OR the Kapowarr envelope reported an `error` (its API wraps every
 * response as `{ error, result }`; a non-null `error` on a 2xx is an application-level failure — ACL boundary).
 */
export class KapowarrParseError extends KapowarrError {
  readonly code = 'KAPOWARR_PARSE_ERROR' as const;
  readonly url: string;
  readonly issues: readonly string[];
  constructor(
    readonly path: string,
    url: string,
    issues: readonly string[],
  ) {
    super(
      `Kapowarr ${path} → response failed shape validation (upstream schema drift / API error?): ` +
        issues.slice(0, 5).join('; '),
    );
    this.url = redactUrl(url);
    this.issues = issues.map((i) => redactSecrets(i));
  }
}
