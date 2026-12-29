// ADR-046 / DESIGN-024 (PLAN-023) — the shared fetch primitives for the Kavita/ABS read clients.
// Mirrors @hnet/arr's ArrHttp behaviour (per-attempt AbortController timeout, GET-only retry on
// 5xx/network, typed errors) but exposes the raw Response so a client can read a pagination header
// (Kavita returns totals in the `Pagination` header) or re-auth on 401. `fetchImpl` is injectable
// so the unit tests run offline (no live-API tests in CI — ADR-010).
import { redactError, redactSecrets as redactNamed, redactSnippet } from '@hnet/redact';
import type { z } from 'zod';
import { BooksHttpError, BooksParseError, BooksTimeoutError, redactSecrets } from './errors';

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_RETRIES = 2;
const RETRYABLE_STATUS = new Set([502, 503, 504]);

export interface RawFetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  /** Only idempotent GETs retry; a caller doing a POST login passes retries: 0. */
  retries?: number;
  fetchImpl?: typeof fetch;
  /**
   * OP1539 — credential values to scrub from the error's body snippet (the URL is already redacted by
   * query-parameter name in the error class). The Kavita key client passes its key here.
   */
  redact?: readonly string[];
  /**
   * OP1539 — fetch's redirect mode. The Kavita key path passes `'manual'`: fetch drops only `Authorization`
   * on a cross-origin redirect, so a custom `x-api-key` header must never follow one (a 3xx then fails as
   * a BooksHttpError instead).
   */
  redirect?: RequestRedirect;
}

/**
 * Fetch with a timeout + bounded retry, throwing typed errors on failure. Returns the raw Response
 * (2xx only — a non-2xx throws BooksHttpError after the retry budget). The body is left unread so the
 * caller can `.json()` it (through parseJson) or read a header.
 */
export async function rawFetch(url: string, options: RawFetchOptions = {}): Promise<Response> {
  const method = options.method ?? 'GET';
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRetries = options.retries ?? (method === 'GET' ? DEFAULT_RETRIES : 0);
  const fetchImpl = options.fetchImpl ?? fetch;

  let attempt = 0;
  for (;;) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method,
        headers: options.headers,
        body: options.body,
        signal: controller.signal,
        ...(options.redirect ? { redirect: options.redirect } : {}),
      });
    } catch (error) {
      clearTimeout(timer);
      if (controller.signal.aborted) throw new BooksTimeoutError(method, url, timeoutMs);
      if (attempt < maxRetries) {
        attempt += 1;
        continue;
      }
      throw scrubError(error, options.redact ?? []);
    }
    clearTimeout(timer);

    if (!response.ok) {
      if (RETRYABLE_STATUS.has(response.status) && attempt < maxRetries) {
        attempt += 1;
        continue;
      }
      const text = await response.text().catch(() => '');
      const snippet = redactSnippet(text, (part) => redactNamed(redactSecrets(part, options.redact ?? [])));
      throw new BooksHttpError(response.status, method, url, snippet || undefined);
    }
    return response;
  }
}

/**
 * OP1539 — an error fetch raised, safe to pass on: the same object unless its text quotes a credential (undici quotes an
 * invalid header value, and the whole URL of an address it cannot read), then a cleaned copy. `secrets` are the values
 * the caller knows; the shared rule (DESIGN-049 D-01) finds the ones behind a name.
 */
export function scrubError(error: unknown, secrets: readonly string[]): unknown {
  return redactError(error, (text) => redactNamed(redactSecrets(text, secrets)));
}

/** Parse a 2xx JSON body through a zod schema; a ZodError becomes BooksParseError (ACL boundary). */
export async function parseJson<S extends z.ZodType>(
  response: Response,
  schema: S,
  method: string,
  url: string,
): Promise<z.infer<S>> {
  const raw = (await response.json().catch(() => undefined)) as unknown;
  const result = schema.safeParse(raw);
  if (!result.success) {
    throw new BooksParseError(
      method,
      url,
      result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
    );
  }
  return result.data;
}
