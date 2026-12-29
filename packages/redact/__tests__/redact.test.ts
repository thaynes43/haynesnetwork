// DESIGN-049 D-01 — the one credential redaction rule every HTTP client shares: which forms of a key it finds, which
// ordinary text it leaves alone, and that a long text cannot make it slow. Every key here is made up.
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { REDACTED, redactError, redactSecrets, redactSnippet, redactUrl } from '../src/index';

const KEY = 'FAKEKEY0123456789FAKEKEY';
const R = String.raw;

/** The whole text, so a test shows what is kept as well as what is gone. */
const cases = (rows: ReadonlyArray<readonly [name: string, text: string, expected: string]>) => {
  it.each(rows)('%s', (_name, text, expected) => {
    expect(redactSecrets(text)).toBe(expected);
    expect(redactSecrets(expected), 'a second pass changes nothing').toBe(expected);
  });
};

describe('forms of a key that are found', () => {
  cases([
    ['url-encoded, both signs', `at http://ll/x?url=http%3A%2F%2Fp%2Fdl%3Fid%3D7%26apikey%3D${KEY}%26file%3Da`, `at http://ll/x?url=http%3A%2F%2Fp%2Fdl%3Fid%3D7%26apikey%3D${REDACTED}%26file%3Da`],
    ['url-encoded ampersand only', `mode=x%26apikey=${KEY}%26out=json&b=1`, `mode=x%26apikey=${REDACTED}%26out=json&b=1`],
    ['url-encoded first parameter', `u=http%3A%2F%2Fp%2Fdl%3Fapikey%3D${KEY}`, `u=http%3A%2F%2Fp%2Fdl%3Fapikey%3D${REDACTED}`],
    ['url-encoded equals sign only', `link=apikey%3D${KEY}&x=1`, `link=apikey%3D${REDACTED}&x=1`],
    ['url-encoded twice', `u=a%2526apikey%253D${KEY}%2526b%253D1`, `u=a%2526apikey%253D${REDACTED}%2526b%253D1`],
    ['url-encoded, the key itself holding an escape', `x%26token%3D${KEY}%2B9%26b%3D1`, `x%26token%3D${REDACTED}%26b%3D1`],
    ['url-encoded JSON', `x=%7B%22apikey%22%3A%22${KEY}%22%7D`, `x=%7B%22apikey%22%3A%22${REDACTED}%22%7D`],
    ['JSON inside a string', R`{"error":"{\"apikey\":\"${KEY}\",\"id\":7}"}`, R`{"error":"{\"apikey\":\"${REDACTED}\",\"id\":7}"}`],
    ['JSON inside a string inside a string', R`"{\\\"token\\\": \\\"${KEY}\\\",\\\"id\\\":7}"`, R`"{\\\"token\\\": \\\"${REDACTED}\\\",\\\"id\\\":7}"`],
    ['JSON inside a string, a quote in the value', R`"{\"apikey\":\"${KEY}\\\"${KEY}\",\"id\":7}"`, R`"{\"apikey\":\"${REDACTED}\",\"id\":7}"`],
    ['JSON inside a string, cut off', R`"{\"apikey\":\"${KEY}`, R`"{\"apikey\":\"${REDACTED}`],
    ['JSON with \\u0022 for the quotes', R`"{\u0022apikey\u0022:\u0022${KEY}\u0022,\u0022id\u0022:7}"`, R`"{\u0022apikey\u0022:\u0022${REDACTED}\u0022,\u0022id\u0022:7}"`],
    ['after an escaped line break', R`"failed\napikey=${KEY}\nnext line"`, R`"failed\napikey=${REDACTED}\nnext line"`],
    ['after an escaped carriage return or tab', R`a\r\ntoken=${KEY}\tapi_key=${KEY}`, R`a\r\ntoken=${REDACTED}\tapi_key=${REDACTED}`],
    ['between escaped ampersands', R`mode=x\u0026apikey=${KEY}\u0026output=json`, R`mode=x\u0026apikey=${REDACTED}\u0026output=json`],
    ['X-Api-Key as a header', `GET /x\nX-Api-Key: ${KEY}\nAccept: */*`, `GET /x\nX-Api-Key: ${REDACTED}\nAccept: */*`],
    ['X-Api-Key in JSON', `{"X-Api-Key":"${KEY}","accept":"*/*"}`, `{"X-Api-Key":"${REDACTED}","accept":"*/*"}`],
    ['X-Api-Key in a printed object', `{ 'x-api-key': '${KEY}', accept: '*/*' }`, `{ 'x-api-key': '${REDACTED}', accept: '*/*' }`],
    ['X-Api-Key in a printed list', `{ 'x-api-key': [ '${KEY}' ] }`, `{ 'x-api-key': [ '${REDACTED}' ] }`],
    ['X-Api-Key in the headers of a Python client', `{'X-Api-Key' => '${KEY}'}`, `{'X-Api-Key' => '${REDACTED}'}`],
    ['Authorization: Bearer', `Authorization: Bearer ${KEY}\nAccept: x`, `Authorization: Bearer ${REDACTED}\nAccept: x`],
    ['Authorization in JSON', `{"Authorization":"Bearer ${KEY}","a":1}`, `{"Authorization":"Bearer ${REDACTED}","a":1}`],
    ['Authorization in JSON inside a string', R`"{\"authorization\":\"Bearer ${KEY}\",\"a\":1}"`, R`"{\"authorization\":\"Bearer ${REDACTED}\",\"a\":1}"`],
    ['Authorization: Basic', 'authorization: Basic RkFLRTpGQUtF==', `authorization: Basic ${REDACTED}`],
    ['Authorization without a scheme', `Authorization: ${KEY}`, `Authorization: ${REDACTED}`],
    ['a bearer key on its own', `sent "Bearer ${KEY}" to the server`, `sent "Bearer ${REDACTED}" to the server`],
    ['ma_password', `http://sab/api?ma_username=me&ma_password=${KEY}&output=json`, `http://sab/api?ma_username=me&ma_password=${REDACTED}&output=json`],
    ['passkey', `announce http://t/a?passkey=${KEY}&x=1`, `announce http://t/a?passkey=${REDACTED}&x=1`],
    ['api-key with a hyphen', `?api-key=${KEY}&x=1`, `?api-key=${REDACTED}&x=1`],
    ['a client setting as the *arrs return it', `{"order":1,"name":"apiKey","label":"API Key","helpText":"Settings, General","value":"${KEY}","type":"textbox"},{"name":"tvCategory","value":"tv"}`, `{"order":1,"name":"apiKey","label":"API Key","helpText":"Settings, General","value":"${REDACTED}","type":"textbox"},{"name":"tvCategory","value":"tv"}`],
    ['a client setting, printed over lines', `{\n  "name": "apiKey",\n  "value": "${KEY}"\n}`, `{\n  "name": "apiKey",\n  "value": "${REDACTED}"\n}`],
    ['a client setting in JSON inside a string', R`"{\"name\":\"apiKey\",\"value\":\"${KEY}\",\"id\":7}"`, R`"{\"name\":\"apiKey\",\"value\":\"${REDACTED}\",\"id\":7}"`],
    ['a client setting, cut off', `{"name":"apiKey","value":"${KEY}`, `{"name":"apiKey","value":"${REDACTED}`],
    ['XML', `<Config><ApiKey>${KEY}</ApiKey><Port>8989</Port></Config>`, `<Config><ApiKey>${REDACTED}</ApiKey><Port>8989</Port></Config>`],
    ['XML in JSON, cut off', R`"<port>1<\/port><apikey>${KEY}<\/apikey>" <apikey>${KEY}`, R`"<port>1<\/port><apikey>${REDACTED}<\/apikey>" <apikey>${REDACTED}`],
    ['a quoted value with a space in it', `{'ma_password': 'FAKE pass word', 'x': 1}`, `{'ma_password': '${REDACTED}', 'x': 1}`],
    ['a key in a link inside HTML', `<a href="http://p/dl?id=1&amp;apikey=${KEY}&amp;x=1">SAB</a>`, `<a href="http://p/dl?id=1&amp;apikey=${REDACTED}&amp;x=1">SAB</a>`],
    ['two keys, one behind an ordinary word', `token: apikey: ${KEY}`, `token: apikey: ${REDACTED}`],
    ['a name and password in the address', `Request cannot be constructed from a URL that includes credentials: http://me:${KEY}@sab:8080/`, `Request cannot be constructed from a URL that includes credentials: http://me:${REDACTED}@sab:8080/`],
    ['a header value fetch refused', `Headers.append: "Bearer ${KEY}\n${KEY}" is an invalid header value.`, `Headers.append: "${REDACTED}" is an invalid header value.`],
  ]);

  it('redactUrl finds the same names as parameters', () => {
    expect(redactUrl(`http://x/a?X-Api-Key=${KEY}&ma_password=${KEY}&passkey=${KEY}&id=1`)).toBe(
      `http://x/a?X-Api-Key=${REDACTED}&ma_password=${REDACTED}&passkey=${REDACTED}&id=1`,
    );
    expect(redactUrl(`http://x/a?link=http%3A%2F%2Fp%3Fapikey%3D${KEY}%26b%3D1&id=1`)).toBe(
      `http://x/a?link=http%3A%2F%2Fp%3Fapikey%3D${REDACTED}%26b%3D1&id=1`,
    );
  });
});

describe('ordinary text stays as it is', () => {
  it.each([
    'The Token: A Story of the Ring',
    'Token: Passkey: 1984',
    'The Bearer of Bad News',
    'Bearer authentication is required for this server',
    'Some.Show.S01E02.The.Token.1080p.WEB-DL.DDP5.1.H.264-GRP',
    'Passkey.2024.2160p.UHD.BluRay.x265-FAKE',
    '[Group] Api Key - 07 [1080p][ABCD1234].mkv',
    '/data/media/tv/The Token (2019)/Season 01/The Token - S01E01 - apikey.mkv',
    R`C:\new\token\readme.txt`,
    R`\\nas\share\books\The Token\1.epub`,
    'http://sonarr.test:8989/api/v3/series/1?includeSeasonImages=true&sortKey=title',
    'http://t/api?csrf_token=1&tokens=2&api_key_id=3&apikeys=4&query=token%3Dx',
    'https://www.googleapis.com/books/v1/volumes?q=intitle:The+Token%3A+A+Story&maxResults=5',
    'token: Invalid input: expected string, received undefined',
    'apiKey: Invalid input: expected string, received undefined',
    'token: Required; apiKey: Required',
    '{"token":null,"apikey":true,"authorization":{"kind":"none"}}',
    'Invalid API key: You must be granted a valid key.',
    'Unable to connect to SABnzbd, please check your settings: Connection refused (sab:8080)',
    'Authorization: required',
    'Missing header Authorization',
    'Send it as Authorization: Bearer <token>',
    'Enter your token:',
    'Put <token> or <apikey> in the address, then <b>save</b>',
    'usage: http://host/<apikey>/<path>',
    '{"name":"apiKey","label":"API Key","value":"","type":"textbox"},{"name":"host","value":"sab"}',
    '{"name":"apiKey"},{"name":"host","value":"sab"}',
    '{"name":"The Token","value":"1984"}',
    'No files found are eligible for import in /data/usenet/tv/The.Token.S01E02.1080p.WEB-DL-GRP',
    'Not an upgrade for existing episode file(s). Existing quality: WEBDL-1080p v1. New Quality WEBDL-720p v1.',
    'The download is stalled with no connections',
    'time 12:30, ratio 16:9, user@example.test, http://host:8080/a@b',
    'missing required environment variables: SONARR_API_KEY, TAUTULLI_API_KEY',
    '50% off, 100%26 more, %, %2, %zz',
  ])('%s', (text) => {
    expect(redactSecrets(text)).toBe(text);
  });
});

describe('a long text', () => {
  const MB = 1_000_000;
  const fill = (unit: string) => unit.repeat(Math.ceil(MB / unit.length)).slice(0, MB);
  // Each one is built to make a careless pattern start again at every character. A pattern that does takes minutes
  // here; the bound is far above what a busy machine needs for one linear pass.
  it.each([
    ['words', 'the quick brown fox '],
    ['one letter', 'a'],
    ['spaces', ' '],
    ['backslashes', '\\'],
    ['quotes', '"'],
    ['escaped quotes', '\\"'],
    ['percent signs', '%'],
    ['an encoded percent sign', '%25'],
    ['a long encoded run', '25'],
    ['names', 'apikey'],
    ['names with a sign', 'apikey='],
    ['names with a space', 'token '],
    ['names with a colon', 'token: '],
    ['open JSON strings', '"apikey":"'],
    ['open escaped JSON strings', '\\"apikey\\":\\"'],
    ['open \\u0022 strings', '\\u0022apikey\\u0022:\\u0022'],
    ['encoded pairs', '%26apikey%3D'],
    ['bearers', 'Bearer '],
    ['authorizations', 'Authorization: Bearer '],
    ['addresses', 'http://'],
    ['addresses with a name', 'http://a:'],
    ['header errors', 'Headers.append: "'],
    ['question marks and ampersands', '?&'],
    ['open settings', '"name":"apikey",'],
    ['open settings with a value', '"name":"apikey","value":"'],
    ['open tags', '<apikey>'],
    ['open tags with a value', '<apikey>a'],
  ])('%s', (_name, unit) => {
    const heads = ['', 'apikey=', '"apikey":"', '\\"apikey\\":\\"', '%26apikey%3D', 'token:', 'Authorization: Bearer ', 'Headers.append: "', 'http://a:', '"name":"apikey",', '<apikey>'];
    const started = performance.now();
    for (const head of heads) redactSecrets(head + fill(unit));
    redactUrl(`http://x/?${fill(unit)}`);
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it('finds the key at the end of a long text', () => {
    expect(redactSecrets(`${fill('x ')} apikey=${KEY}`).endsWith(` apikey=${REDACTED}`)).toBe(true);
  });
});

describe('redactSnippet', () => {
  it('redacts before it cuts, so no first part of a key is left at the limit', () => {
    const out = redactSnippet(`${'x'.repeat(280)} "apikey":"${KEY}"`);
    expect(out).toHaveLength(300);
    expect(out).not.toContain('FAKE');
    expect(redactSnippet('short')).toBe('short');
  });
});

describe('redactError', () => {
  /** What Node's fetch throws for an address it cannot read: the URL in the message, the stack, the cause and `cause.input`. */
  const malformed = async () => fetch(`http://sab:99999/api?mode=queue&apikey=${KEY}`).then(() => undefined, (e: unknown) => e as TypeError);

  it('takes the key out of every part of a fetch error that quotes the URL', async () => {
    const error = await malformed();
    expect(inspect(error, { depth: 5, showHidden: true })).toContain(KEY); // this is what Node really does
    const clean = redactError(error) as Error;
    expect(inspect(clean, { depth: 5, showHidden: true })).not.toContain(KEY);
    expect(clean.stack).not.toContain(KEY);
    expect(clean.message).toBe(`Failed to parse URL from http://sab:99999/api?mode=queue&apikey=${REDACTED}`);
    expect(clean).toBeInstanceOf(TypeError);
    expect((clean.cause as { code?: string }).code).toBe('ERR_INVALID_URL');
  });

  it('gives the same object back when there is nothing to hide', () => {
    const plain = new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
    expect(redactError(plain)).toBe(plain);
    expect(redactError(undefined)).toBeUndefined();
    expect(redactError(`apikey=${KEY}`)).toBe(`apikey=${REDACTED}`);
  });

  it('keeps the type and message a caller looks at when only the cause quotes the key', () => {
    const clean = redactError(new TypeError('fetch failed', { cause: new Error(`no route for ?apikey=${KEY}`) })) as Error;
    expect(clean).toBeInstanceOf(TypeError);
    expect(clean.message).toBe('fetch failed');
    expect(inspect(clean)).not.toContain(KEY);
  });

  it('ends on an error that is its own cause', () => {
    const loop = new Error(`apikey=${KEY}`);
    loop.cause = loop;
    expect(inspect(redactError(loop), { depth: 20 })).not.toContain(KEY);
  });
});
