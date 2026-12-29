// DESIGN-049 D-01 — Google Books takes its key as a parameter named only `key`. That is an ordinary word, so the shared
// rule does not know it; here it counts as a name behind the `?` or `&` of a URL (plain or encoded).
import { redactSecrets } from '@hnet/redact';

const KEY_PARAM = /((?:[?&]|&amp;|\\u0026|%(?:25){0,4}(?:26|3f))key(?:=|%(?:25){0,4}3d))[^&\s"'<>\\#]*/gi;

/** Redact the Google Books `key` parameter, and every credential the shared rule knows, so none lands in an error or a log. */
export function redactKey(text: string): string {
  return redactSecrets(text).replace(KEY_PARAM, '$1REDACTED');
}
