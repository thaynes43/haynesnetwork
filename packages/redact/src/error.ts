import { REDACTED, isSecretName, redactSecrets } from './redact';

type Redact = (text: string) => string;

/**
 * The first part of a response body, for an error. Redacted BEFORE it is cut: a limit that lands inside a credential
 * would otherwise leave a first part of it. Only the start of a large body is looked at.
 */
export function redactSnippet(text: string, redact: Redact = redactSecrets): string {
  return redact(text.slice(0, 4000)).slice(0, 300);
}

/** What lies deeper than this is dropped, as is what holds itself (an error can be its own cause). */
const MAX_DEPTH = 5;

/**
 * What a client may pass on of an error it did not make. `fetch` quotes the whole URL, key included, of an address it
 * cannot read: in the message, the stack, the cause and `cause.input`. An error with nothing to hide comes back as the
 * same object. Any other comes back as a copy with the message, the stack, the name, the plain fields (`code`), the
 * errors of an AggregateError and the cause, all cleaned; so does an error that is its own cause or has a very deep one,
 * key or not. Of the types only TypeError is kept: every other error becomes an Error with the old name. A cause may
 * also be a text, a URL, a list or a plain object. Not looked into: a field that is an object, and a cause of another
 * class (a Response, a Headers).
 */
export function redactError(error: unknown, redact: Redact = redactSecrets): unknown {
  return clean(error, redact, []);
}

/** The value itself when there is nothing to hide in it. `inside` is what holds it, from the outermost on. */
function clean(value: unknown, redact: Redact, inside: readonly unknown[]): unknown {
  if (typeof value === 'string') return redact(value);
  if (typeof value !== 'object' || value === null) return value;
  if (value instanceof URL) {
    const href = redact(value.href);
    return href === value.href ? value : href;
  }
  const isPlain = [Object.prototype, null].includes(Object.getPrototypeOf(value) as object | null);
  if (!(value instanceof Error) && !Array.isArray(value) && !isPlain) return value;
  if (inside.length > MAX_DEPTH || inside.includes(value)) return undefined;
  const within = [...inside, value];
  if (value instanceof Error) return cleanError(value, redact, within);
  if (Array.isArray(value)) {
    const items = value.map((item) => clean(item, redact, within));
    return items.every((item, i) => item === value[i]) ? value : items;
  }
  const entries = Object.entries(value);
  const cleaned = entries.map(([key, item]) => {
    const holdsKey = isSecretName(key) && (Array.isArray(item) || (typeof item === 'string' && item !== ''));
    return [key, holdsKey ? REDACTED : clean(item, redact, within)] as const;
  });
  return cleaned.every(([, item], i) => item === entries[i]![1]) ? value : Object.fromEntries(cleaned);
}

function cleanError(error: Error, redact: Redact, within: readonly unknown[]): Error {
  const message = redact(error.message);
  const stack = error.stack === undefined ? undefined : redact(error.stack);
  const cause = clean(error.cause, redact, within);
  const errors = error instanceof AggregateError ? clean(error.errors, redact, within) : undefined;
  const done = ['cause', 'name', ...(error instanceof AggregateError ? ['errors'] : [])];
  const fields = Object.entries(error).filter(([key]) => !done.includes(key));
  const texts = fields.map(([key, value]) => [key, typeof value === 'string' ? redact(value) : value] as const);
  const same =
    message === error.message &&
    stack === error.stack &&
    cause === error.cause &&
    (!(error instanceof AggregateError) || errors === error.errors) &&
    texts.every(([, value], i) => value === fields[i]![1]);
  if (same) return error;
  const Type = error instanceof TypeError ? TypeError : Error;
  const copy = new Type(message, cause === undefined ? undefined : { cause });
  if (copy.name !== error.name) copy.name = error.name;
  copy.stack = stack;
  if (errors !== undefined) Object.defineProperty(copy, 'errors', { value: errors, configurable: true, writable: true });
  for (const [key, value] of texts) {
    if (['string', 'number', 'boolean'].includes(typeof value)) Object.assign(copy, { [key]: value });
  }
  return copy;
}

/** The options of an error class that keeps the original as `cause`, with that cause cleaned. */
export function redactCause(options: { cause?: unknown } | undefined, redact: Redact = redactSecrets): { cause?: unknown } | undefined {
  return options?.cause === undefined ? options : { ...options, cause: redactError(options.cause, redact) };
}
