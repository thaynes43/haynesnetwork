// ADR-046 / DESIGN-024 (PLAN-023 — Books & Audiobooks Library ledger). Typed error taxonomy
// for the Kavita + Audiobookshelf READ clients. Mirrors the @hnet/arr taxonomy (DESIGN-005 D-18):
// credentials travel only in the Authorization header / login body and are NEVER interpolated into
// URLs or error strings. There is NO write client — @hnet/books is read-only (hard rule 4 extension:
// Kavita/ABS are the source of truth for book media; the app only syncs IN).
import { redactSecrets as redactNamed } from '@hnet/redact';

/**
 * OP1539 — a query parameter whose NAME says it carries a credential (`apiKey`, `token`, `password`, …).
 * Every error that prints a request URL runs it through redactUrl first, so a key that ever rides in a
 * query (Kavita's pre-0.9.2 cover `?apiKey=`, Plugin/authenticate) can't reach a log line or a stored
 * error. Matched on the name, not the value, so it holds for a key the error class never saw.
 */
const SECRET_QUERY_PARAM = /api[-_]?key|^key$|token|password|secret|^auth(?:key|orization)?$/i;

/** The URL with the value of every credential-named query parameter replaced by `[redacted]`. */
export function redactUrl(url: string): string {
  const own = url.replace(/([?&])([^=&#]*)=([^&#]*)/g, (whole, sep: string, name: string) =>
    SECRET_QUERY_PARAM.test(decodeURIComponentSafe(name)) ? `${sep}${name}=[redacted]` : whole,
  );
  return redactNamed(own); // the shared rule (DESIGN-049 D-01): a key a parameter list cannot show, a URL inside the URL
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Replace every occurrence of each secret in `text` with `[redacted]` (OP1539 — the value-based
 * second line behind redactUrl, for a response body or a fetch error that might echo a credential
 * back). Every non-empty secret is scrubbed, however short: over-redacting an error beats leaking.
 */
export function redactSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (!secret) continue;
    out = out.split(secret).join('[redacted]');
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) out = out.split(encoded).join('[redacted]');
  }
  return out;
}

/** Base class — lets callers `catch (e) { if (e instanceof BooksError) … }`. */
export class BooksError extends Error {
  constructor(message: string) {
    super(redactNamed(message));
    this.name = new.target.name;
  }
}

/** assertBooksEnv failed — names the missing (or, OP1539, malformed) variables, never their values. */
export class BooksConfigError extends BooksError {
  readonly code = 'BOOKS_CONFIG_MISSING' as const;
  constructor(
    readonly missing: readonly string[],
    readonly invalid: readonly string[] = [],
  ) {
    super(
      [
        missing.length > 0 ? `missing required books environment variables: ${missing.join(', ')}` : '',
        invalid.length > 0 ? `invalid books environment variables: ${invalid.join(', ')}` : '',
      ]
        .filter(Boolean)
        .join('; '),
    );
  }
}

/** Non-2xx response from a Kavita/ABS endpoint. */
export class BooksHttpError extends BooksError {
  readonly code = 'BOOKS_HTTP_ERROR' as const;
  readonly url: string;
  readonly bodySnippet?: string;
  constructor(
    readonly status: number,
    readonly method: string,
    url: string,
    bodySnippet?: string,
  ) {
    const safeUrl = redactUrl(url);
    super(`${method} ${safeUrl} → HTTP ${status}${bodySnippet ? ` — ${bodySnippet}` : ''}`);
    this.url = safeUrl;
    this.bodySnippet = bodySnippet === undefined ? undefined : redactNamed(bodySnippet);
  }
}

/**
 * A login exchange (Kavita /api/Account/login, ABS /login) failed — the token could not be minted — or
 * (OP1539) Kavita refused the configured auth key. The detail never carries a credential.
 */
export class BooksAuthError extends BooksError {
  readonly code = 'BOOKS_AUTH_FAILED' as const;
  readonly detail?: string;
  constructor(
    readonly server: string,
    detail?: string,
  ) {
    super(`${server} authentication failed${detail ? ` — ${detail}` : ''}`);
    this.detail = detail === undefined ? undefined : redactNamed(detail);
  }
}

/** The request exceeded the client timeout (aborted). */
export class BooksTimeoutError extends BooksError {
  readonly code = 'BOOKS_TIMEOUT' as const;
  readonly url: string;
  constructor(
    readonly method: string,
    url: string,
    readonly timeoutMs: number,
  ) {
    const safeUrl = redactUrl(url);
    super(`${method} ${safeUrl} → timed out after ${timeoutMs}ms`);
    this.url = safeUrl;
  }
}

/** A 2xx response body failed its zod schema — upstream schema drift (BC-03 ACL boundary). */
export class BooksParseError extends BooksError {
  readonly code = 'BOOKS_PARSE_ERROR' as const;
  readonly url: string;
  readonly issues: readonly string[];
  constructor(
    readonly method: string,
    url: string,
    issues: readonly string[],
  ) {
    const safeUrl = redactUrl(url);
    super(
      `${method} ${safeUrl} → response failed schema validation (upstream schema drift?): ` +
        issues.slice(0, 5).join('; '),
    );
    this.url = safeUrl;
    this.issues = issues.map((i) => redactNamed(i));
  }
}
