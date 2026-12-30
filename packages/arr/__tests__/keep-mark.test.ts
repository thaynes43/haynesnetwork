// DESIGN-055 D-16 decision 14 — the Keep Mark's reads and its one write, as Sonarr 4.0.20.3012 answers and takes them.
import { describe, expect, it } from 'vitest';
import { isKeepMark, keepMarkFor, sameFileQuality } from '../src/index';
import { SonarrClient } from '../src/read';
import { SonarrWriteClient } from '../src/write';
import { stubFetch, TEST_OPTS } from './helpers';

const web = { id: 3, name: 'WEBDL-1080p', source: 'web', resolution: 1080 };
const remux = { id: 21, name: 'Bluray-2160p Remux', source: 'blurayRaw', resolution: 2160 };
const make = (routes: Parameters<typeof stubFetch>[0]) => {
  const stub = stubFetch(routes);
  const o = { baseUrl: 'http://sonarr.test:8989', fetchImpl: stub.fetchImpl, ...TEST_OPTS };
  return { read: new SonarrClient(o), write: new SonarrWriteClient(o), calls: stub.calls };
};

describe('the Keep Mark', () => {
  it('is the last entry of the profile, allowed or not, with version 99 and real 99', async () => {
    const items = [
      { quality: web, items: [], allowed: true },
      { id: 1001, name: 'WEB 2160p', items: [{ quality: { id: 18, name: 'WEBDL-2160p' }, items: [], allowed: true }], allowed: true },
      { quality: remux, items: [], allowed: false },
    ];
    const { read, calls } = make([{ path: '/api/v3/qualityprofile/7', body: { id: 7, name: 'FHD-UHD', cutoff: 21, items } }]);
    expect(keepMarkFor(await read.getQualityLadder(7))).toEqual({ quality: remux, revision: { version: 99, real: 99, isRepack: false } });
    expect(calls).toHaveLength(1);
  });

  it('is none when the last entry is a group, whose members compare as equal, or when there is none', async () => {
    const group = { id: 1001, name: 'Best', items: [{ quality: remux, items: [], allowed: true }], allowed: true };
    for (const items of [[{ quality: web, items: [], allowed: true }, group], []]) {
      const { read } = make([{ path: '/api/v3/qualityprofile/7', body: { id: 7, name: 'X', items } }]);
      expect(keepMarkFor(await read.getQualityLadder(7))).toBeNull();
    }
  });

  it('is read from one file with every field of its quality, so that the same one can go back', async () => {
    const quality = { quality: web, revision: { version: 2, real: 1, isRepack: true } };
    const { read } = make([{ path: '/api/v3/episodefile/42', body: { id: 42, seriesId: 1, path: '/tv/S/a.mkv', relativePath: 'a.mkv', size: 5, quality } }]);
    expect(await read.findEpisodeFile(42)).toEqual({ id: 42, seriesId: 1, path: '/tv/S/a.mkv', size: 5, quality });
    expect(await read.findEpisodeFile(43)).toBeNull();
  });

  it('is written to the one file and names nothing but its quality', async () => {
    const { write, calls } = make([{ method: 'PUT', path: '/api/v3/episodefile/bulk', status: 202, body: [] }]);
    await write.setEpisodeFileQuality(42, { quality: remux, revision: { version: 99, real: 99, isRepack: false } });
    expect(calls.map((c) => [c.method, c.url.pathname, c.body])).toEqual([['PUT', '/api/v3/episodefile/bulk', [{ id: 42, quality: { quality: remux, revision: { version: 99, real: 99, isRepack: false } } }]]]);
  });

  it('is told from every quality a file can really have, and compared by quality, version and real', () => {
    const q = (quality: typeof web, version: number, real: number) => ({ quality, revision: { version, real } });
    expect([q(remux, 99, 99), q(web, 99, 99), q(remux, 1, 0), q(remux, 99, 0), { quality: remux }, null, undefined].map(isKeepMark)).toEqual([true, true, false, false, false, false, false]);
    expect(sameFileQuality(q(web, 1, 0), { quality: { id: 3, name: 'WEB' }, revision: { version: 1, real: 0, isRepack: false } })).toBe(true);
    expect([q(remux, 1, 0), q(web, 2, 0), q(web, 1, 1), null].map((o) => sameFileQuality(q(web, 1, 0), o))).toEqual([false, false, false, false]);
  });

  it('is seen in the file list of a show, and the propers setting in the settings', async () => {
    const { read } = make([
      { path: '/api/v3/episodefile', body: [{ id: 1, quality: { quality: remux, revision: { version: 99, real: 99 } } }, { id: 2, quality: { quality: web, revision: { version: 1, real: 0 } } }, { id: 3 }] },
      { path: '/api/v3/config/mediamanagement', body: { recycleBin: '', downloadPropersAndRepacks: 'doNotPrefer' } },
    ]);
    expect((await read.listEpisodeFiles(1)).map((f) => isKeepMark(f.quality))).toEqual([true, false, false]);
    expect((await read.listEpisodeFileReleases(1)).map((f) => isKeepMark(f.quality))).toEqual([true, false, false]);
    expect((await read.getMediaManagement()).propers).toBe('doNotPrefer');
  });
});
