import { redactSecrets } from './redact';

type Redact = (text: string) => string;

/**
 * The first part of a response body, for an error. Redacted BEFORE it is cut: a limit that lands inside a credential
 * would otherwise leave a first part of it. Only the start of a large body is looked at.
 */
export function redactSnippet(text: string, redact: Redact = redactSecrets): string {
  return redact(text.slice(0, 4000)).slice(0, 300);
}

/** A cause deeper than this is dropped (an error can be its own cause). */
const MAX_CAUSES = 5;

/**
 * What a client may pass on of an error it did not make. `fetch` quotes the whole URL, key included, of an address it
 * cannot read: in the message, the stack, the cause and `cause.input`. An error with nothing to hide comes back as the
 * same object; otherwise a copy without the credential, with the type, the name, the code and a cleaned cause.
 */
export function redactError(error: unknown, redact: Redact = redactSecrets, depth = 0): unknown {
  if (typeof error === 'string') return redact(error);
  if (!(error instanceof Error)) return error;
  const message = redact(error.message);
  const stack = error.stack === undefined ? undefined : redact(error.stack);
  const cause = depth < MAX_CAUSES ? redactError(error.cause, redact, depth + 1) : undefined;
  const fields = Object.entries(error).filter(([key]) => key !== 'cause' && key !== 'name');
  const texts = fields.map(([key, value]) => [key, typeof value === 'string' ? redact(value) : value] as const);
  const same =
    message === error.message &&
    stack === error.stack &&
    cause === error.cause &&
    texts.every(([, value], i) => value === fields[i]![1]);
  if (same) return error;
  const Type = error instanceof TypeError ? TypeError : Error;
  const copy = new Type(message, cause === undefined ? undefined : { cause });
  if (copy.name !== error.name) copy.name = error.name;
  copy.stack = stack;
  for (const [key, value] of texts) {
    if (['string', 'number', 'boolean'].includes(typeof value)) Object.assign(copy, { [key]: value });
  }
  return copy;
}

/** The options of an error class that keeps the original as `cause`, with that cause cleaned. */
export function redactCause(options: { cause?: unknown } | undefined, redact: Redact = redactSecrets): { cause?: unknown } | undefined {
  return options?.cause === undefined ? options : { ...options, cause: redactError(options.cause, redact) };
}
