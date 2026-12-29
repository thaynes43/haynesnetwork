// ADR-045 / DESIGN-023 — typed error taxonomy for the @hnet/openwebui GROUP client (the portal's OWUI
// group-management surface, distinct from the packages/sync read-only usage client). The API key travels
// ONLY in the Authorization: Bearer header, never in URLs/logs.
import { redactCause, redactSecrets, redactUrl } from '@hnet/redact';

export class OwuiError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    // DESIGN-049 D-01 — whatever a subclass puts in, neither the message nor the original error keeps a credential.
    super(redactSecrets(message), redactCause(options));
    this.name = new.target.name;
  }
}

export class OwuiConfigError extends OwuiError {
  readonly code = 'OWUI_CONFIG_MISSING' as const;
  constructor(readonly missing: readonly string[]) {
    super(`missing required Open WebUI environment variables: ${missing.join(', ')}`);
  }
}

export class OwuiHttpError extends OwuiError {
  readonly code = 'OWUI_HTTP_ERROR' as const;
  readonly url: string;
  readonly bodySnippet?: string;
  constructor(
    readonly status: number,
    readonly method: string,
    url: string,
    bodySnippet?: string,
  ) {
    super(`${method} ${url} → HTTP ${status}${bodySnippet ? ` — ${bodySnippet}` : ''}`);
    this.url = redactUrl(url);
    this.bodySnippet = bodySnippet === undefined ? undefined : redactSecrets(bodySnippet);
  }
}

export class OwuiNetworkError extends OwuiError {
  readonly code = 'OWUI_NETWORK_ERROR' as const;
  readonly url: string;
  constructor(
    readonly method: string,
    url: string,
    options?: { cause?: unknown },
  ) {
    super(`${method} ${url} → network request failed (host unreachable, refused, or DNS)`, options);
    this.url = redactUrl(url);
  }
}

export class OwuiTimeoutError extends OwuiError {
  readonly code = 'OWUI_TIMEOUT' as const;
  readonly url: string;
  constructor(
    readonly method: string,
    url: string,
    readonly timeoutMs: number,
  ) {
    super(`${method} ${url} → timed out after ${timeoutMs}ms`);
    this.url = redactUrl(url);
  }
}

export class OwuiParseError extends OwuiError {
  readonly code = 'OWUI_PARSE_ERROR' as const;
  readonly url: string;
  readonly issues: readonly string[];
  constructor(
    readonly method: string,
    url: string,
    issues: readonly string[],
  ) {
    super(
      `${method} ${url} → response failed shape validation (upstream schema drift?): ` +
        issues.slice(0, 5).join('; '),
    );
    this.url = redactUrl(url);
    this.issues = issues.map((i) => redactSecrets(i));
  }
}
