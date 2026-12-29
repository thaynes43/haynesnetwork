// DESIGN-049 D-01 (PLAN-068 S3; one shared place since OP1562) — the credential redaction every HTTP client uses.
//
// Most *arr-family services take their key in a header, but some cannot: Tautulli, LazyLibrarian and SABnzbd
// authenticate by an `apikey` QUERY parameter, TMDB v3 and Kapowarr by `api_key`. A request URL is then itself a secret,
// and it reaches an error in more ways than the URL a client adds: a server quotes it in its answer (as JSON, as JSON
// inside a string, or url-encoded inside another URL), and `fetch` quotes the whole of an address it cannot read. Error
// text goes to the logs, to `sync_runs.error` and to audit rows, so every client passes what it puts in an error
// through this file.
//
// This package knows no client and has no dependency; the client packages know this one and not each other.
//
// What it finds: the VALUE behind one of the names below, whatever joins the two. What it leaves: everything else.
// Titles, release names, paths and error sentences come through here too, so a name counts only as a whole word followed
// by `=` or `:`, and the ambiguous form (`Token: A Story`, `token: Required`) only when the value looks like a key.
//
// Known limits, chosen. After `token: `, `passkey: ` or `Authorization: ` (a colon and a space, no quotes, no scheme) one
// plain word of up to 16 letters stays, as titles and validation messages need: a real key of letters alone would stay
// too. Not looked for: `["X-Api-Key","…"]`, `--apikey=…`, `SOME_API_KEY=…` and a url-encoded `Authorization` header.

/** Query-parameter names whose VALUES are credentials — lower-case; matched case-insensitively. */
export const SECRET_QUERY_PARAMS: readonly string[] = [
  'apikey', // Tautulli, LazyLibrarian, SABnzbd, Newznab indexers
  'api_key', // TMDB v3, Kapowarr
  'api-key',
  'x-api-key', // the *arrs' header
  'token', // the webhook receivers' `?token=`
  'x-plex-token', // Plex takes its token as a parameter too; this app sends it only as a header
  'passkey', // torrent trackers
  'ma_password', // SABnzbd's own login
];

/** What a redacted value is replaced with. */
export const REDACTED = 'REDACTED';

const SECRET_NAMES = new Set(SECRET_QUERY_PARAMS);

function decodeName(raw: string): string {
  try {
    return decodeURIComponent(raw.replace(/\+/g, ' ')).trim().toLowerCase();
  } catch {
    return raw.trim().toLowerCase(); // malformed %-escape — compare the raw name
  }
}

/**
 * Redact the value of every credential query parameter in a URL string. Structure-preserving: nothing
 * else in the URL is decoded, re-encoded or reordered (so the result still reads as the request that was
 * made). A parameter NAME is compared after percent-decoding, so `X%2DPlex%2DToken=…` is caught too. The
 * whole URL then gets the free-text pass as well, which catches what a `&`-split cannot see (a `;`-joined
 * pair, a key pasted into the path, a URL inside the URL). Strings that are not URLs get the free-text pass alone.
 */
export function redactUrl(url: string): string {
  const q = url.indexOf('?');
  if (q < 0) return redactSecrets(url);
  const hash = url.indexOf('#', q);
  const end = hash < 0 ? url.length : hash;
  const query = url
    .slice(q + 1, end)
    .split('&')
    .map((pair) => {
      const eq = pair.indexOf('=');
      const rawName = eq < 0 ? pair : pair.slice(0, eq);
      return SECRET_NAMES.has(decodeName(rawName)) ? `${rawName}=${REDACTED}` : pair;
    })
    .join('&');
  return redactSecrets(url.slice(0, q + 1) + query + url.slice(end));
}

// Every repeat below is bounded, or cannot match the same text in two ways: the work grows with the length of the text
// and no faster (the tests hold 1 MB of the worst shapes against it).

const NAMES = SECRET_QUERY_PARAMS.join('|');
/** A quote, plain or as a string inside a string writes it: `"`, `\"`, `\\\"`, `\u0022`, `&quot;`. */
const QUOTE = String.raw`(?:\\{0,8}["']|\\{1,8}u002[27]|&quot;|&#3[49];)`;
/**
 * What may stand before a name: the start, a character no name is made of, or an escape that writes one (`\n`, `\u0026`).
 * A word character or '-' may not, so `csrf_token=` and the `token` in `x-plex-token` are never taken as the name.
 */
const BEFORE = String.raw`^|[^A-Za-z0-9_-]|\\u[0-9a-f]{4}|\\x[0-9a-f]{2}|\\[nrtbf]`;
/** Boundary, name, closing quote, `=` or `:` (or `=>`, `%3D`), an opening `[`, opening quote. The value starts where this ends. */
const PAIR = new RegExp(
  String.raw`(${BEFORE})(${NAMES}|(?:proxy-)?authorization)(${QUOTE}?)(\s*(?:=>|[=:])\s*(?:\[\s*(?=${QUOTE}))?|%(?:25){0,4}3d)(${QUOTE}?)`,
  'gi',
);

/** A value without quotes ends at the first delimiter of a URL or a text, plain or escaped. */
const BARE_VALUE = /(?:[^&\s#"'<>,;}\\]+|\\(?!\\{0,8}(?:["'nrt]|u00(?:2[267]|3[ce]))))*/iy;
const SCHEME = /(?:bearer|basic|token|apikey)\s+/iy;

const quotedValues = new Map<string, RegExp>();
/** A quoted value ends at the quote that opened it. A longer escape before that quote belongs to the value. */
function quotedValue(open: string): RegExp {
  let re = quotedValues.get(open);
  if (!re) {
    const depth = /^\\*/.exec(open)![0].length;
    const quote = open.slice(depth);
    if (quote.startsWith('&')) re = /[^&]*/iy;
    else if (depth === 0) re = new RegExp(String.raw`(?:[^${quote}\\]+|\\[\s\S])*`, 'iy');
    else re = new RegExp(String.raw`(?:[^"'\\]+|\\{${depth + 1},}${quote}|\\+(?!\\|${quote}))*`, 'iy');
    quotedValues.set(open, re);
  }
  return re;
}

function matchAt(re: RegExp, text: string, at: number): string {
  re.lastIndex = at;
  return re.exec(text)?.[0] ?? '';
}

/** One ordinary word or a short number, as a title or a sentence goes on after a colon. */
const WORD = /^(?:\p{L}[\p{Ll}’]{0,15}|\p{Lu}{1,5}|\d{1,4})?[.!?:)\]…]*$/u;
/** How a validation message goes on after a field name (`apiKey: Invalid input: …`). */
const VALIDATION = /^(?:invalid|required|expected|unexpected|missing|unrecognized|too|must|is|not)\b/i;

function isOrdinary(name: string, nameQuote: string, sep: string, value: string): boolean {
  if (value === '[redacted]') return true; // already done, by the rule of another package
  if (nameQuote && /^(?:null|true|false|\{+)$/.test(value)) return true; // JSON that holds no text here
  if (sep.startsWith('%')) return /^token$/i.test(name); // `query=token%3Dx` is what somebody searched for
  if (!/:\s+$/.test(sep)) return false; // `name=value` and `name:value` are never prose
  if (/^(?:token|passkey|(?:proxy-)?authorization)$/i.test(name)) return WORD.test(value);
  return /^api[_-]?key$/i.test(name) && VALIDATION.test(value);
}

function redactPairs(text: string): string {
  let out = '';
  let done = 0;
  PAIR.lastIndex = 0;
  for (let m = PAIR.exec(text); m; m = PAIR.exec(text)) {
    const [, , name = '', nameQuote = '', sep = '', open = ''] = m;
    let start = PAIR.lastIndex;
    const scheme = /authorization$/i.test(name) ? matchAt(SCHEME, text, start).length : 0;
    start += scheme;
    const value = matchAt(open ? quotedValue(open.toLowerCase()) : BARE_VALUE, text, start);
    const empty = value === '' && !sep.includes('='); // `Enter your token:`, `Authorization: Bearer <token>`
    if (!open && (empty || (!scheme && isOrdinary(name, nameQuote, sep, value)))) {
      PAIR.lastIndex = start - 1; // the value may itself be a name: `token: apikey: …`
      continue;
    }
    out += text.slice(done, start) + REDACTED;
    done = start + value.length;
    PAIR.lastIndex = done;
  }
  return out + text.slice(done);
}

/**
 * The same pair url-encoded, as a URL inside a URL has it: `%26apikey%3D…`, `%26apikey=…`, `%2526apikey%253D…`,
 * `%22apikey%22%3A%22…`. The name must stand behind an encoded sign, so a searched title (`q=The+Token%3A+A+Story`)
 * is not one. The value ends at a sign of the same encoding depth: `%2B` inside a key belongs to it.
 */
const ENCODED_PAIR = new RegExp(
  String.raw`(%((?:25){0,4})(?:0[9ad]|2[0-46-9a-cef]|3[a-f]|40|5[bd]|7[bd])(?:${NAMES})` +
    String.raw`(?:=|%\2(?:3d)|%\2(?:22)%\2(?:3a)(?:%\2(?:20))?%\2(?:22)))` +
    String.raw`(?:[^&\s#"'<>,;}\\%]+|%(?!\2(?:0[ad]|2[0236c]|3[bce]|7d)))*`,
  'gi',
);

/** The field of a client's settings as the *arrs return it: `{"name":"apiKey","label":"API Key",…,"value":"…"}`. */
const SETTING = new RegExp(
  String.raw`(${QUOTE})name\1\s*:\s*\1(?:${NAMES})\1[^{}]{0,1000}?\1value\1\s*:\s*\1`,
  'gi',
);
/** `<apikey>…</apikey>`. The end tag, or the end of a cut text, must follow: `<token>` alone is a placeholder. */
const XML_TAG = new RegExp(String.raw`(<(?:${NAMES})>\s{0,100})[^<\s\\]{1,4096}(?=\s{0,100}<\\?/(?:${NAMES})>|$)`, 'gi');

function redactSettings(text: string): string {
  let out = '';
  let done = 0;
  SETTING.lastIndex = 0;
  for (let m = SETTING.exec(text); m; m = SETTING.exec(text)) {
    const start = SETTING.lastIndex;
    const value = matchAt(quotedValue(m[1]!.toLowerCase()), text, start);
    if (value === '') continue; // the setting is not filled in
    out += text.slice(done, start) + REDACTED;
    done = start + value.length;
    SETTING.lastIndex = done;
  }
  return out + text.slice(done);
}

/** A key sent as `Bearer`, without its header's name. In a sentence the next word is short and has no digit. */
const BEARER = /\b(bearer\s+)([A-Za-z0-9._~+/=-]{12,})/gi;
/** `http://name:password@host`: `fetch` refuses such an address and quotes it. */
const USER_INFO = /(:\/\/[^\s/:@?#"']{0,256}:)[^\s/@?#"']{1,1024}@/g;
/** `fetch` refuses a header value with a line break in it, and quotes the value without the header's name. */
const REFUSED_HEADER = /(\bHeaders\.[a-z]{1,20}: ")[^"]{1,4096}(?=" is an invalid header value)/g;

/** Redact every credential in free text: an error message, a response body, a line of a log. */
export function redactSecrets(text: string): string {
  return redactPairs(
    redactSettings(text)
      .replace(XML_TAG, (_m, lead: string) => lead + REDACTED)
      .replace(REFUSED_HEADER, (_m, lead: string) => lead + REDACTED)
      .replace(USER_INFO, (_m, lead: string) => `${lead}${REDACTED}@`)
      .replace(ENCODED_PAIR, (_m, lead: string) => lead + REDACTED),
  ).replace(BEARER, (m, lead: string, value: string) => (value.length >= 20 || /\d/.test(value) ? lead + REDACTED : m));
}
