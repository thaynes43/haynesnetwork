// DESIGN-049 D-01 — DownloadsHttpError puts the text of a fetch error in its message, and Node's fetch quotes the whole
// URL of an address it cannot read (the real one runs here: it refuses port 99999 before any network). The key is made up.
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { ProwlarrReadClient, QbittorrentClient, SabnzbdReadClient } from '../src/read';
import { ProwlarrWriteClient, SabnzbdWriteClient } from '../src/write';
import { DownloadsHttpError } from '../src/errors';

const KEY = 'FAKEKEY0123456789FAKEKEY';
const caught = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as DownloadsHttpError);
const all = (error: unknown) => inspect(error, { depth: 6, showHidden: true });

describe('DownloadsHttpError holds no key', () => {
  it('SABnzbd at a malformed address, read and write', async () => {
    const options = { baseUrl: 'http://sab.test:99999', apiKey: KEY };
    for (const call of [
      new SabnzbdReadClient(options).getQueue(),
      new SabnzbdWriteClient(options).deleteHistoryJob('SABnzbd_nzo_fake01'),
    ]) {
      const error = await caught(call);
      expect(error).toBeInstanceOf(DownloadsHttpError);
      expect(error!.message).toContain('Failed to parse URL'); // the reason is still there
      expect(error!.message).toContain('apikey=REDACTED');
      expect(all(error)).not.toContain(KEY);
    }
  });

  it('a Prowlarr key with a line break in it, which fetch quotes', async () => {
    const options = { baseUrl: 'http://prowlarr.test', apiKey: `${KEY}\n${KEY}` };
    for (const client of [new ProwlarrReadClient(options), new ProwlarrWriteClient(options)]) {
      const error = await caught(client.getIndexer(1));
      expect(error).toBeInstanceOf(DownloadsHttpError);
      expect(error!.message).toContain('is an invalid header value');
      expect(all(error)).not.toContain(KEY);
    }
  });

  it('a name and password in the address of qBittorrent', async () => {
    const error = await caught(new QbittorrentClient({ baseUrl: `http://me:${KEY}@qb.test` }).countUnsatisfied('books'));
    expect(error).toBeInstanceOf(DownloadsHttpError);
    expect(all(error)).not.toContain(KEY);
  });

  it('the URL and the detail given to the error itself', () => {
    const error = new DownloadsHttpError(`http://sab.test/api?ma_password=${KEY}`, 500, `said {"X-Api-Key":"${KEY}"}`);
    expect(error.url).toBe('http://sab.test/api?ma_password=REDACTED');
    expect(error.message).toBe('downloads request http://sab.test/api?ma_password=REDACTED failed (HTTP 500): said {"X-Api-Key":"REDACTED"}');
  });
});
