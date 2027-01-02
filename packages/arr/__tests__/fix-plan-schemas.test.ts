// DESIGN-055 D-16 — the fields the one-press Fix added to shapes that older jobs read too (media info, Seerr requests, a
// command's body). A value of an unexpected kind reads as absent: it may never fail the whole read for the other jobs.
import { describe, expect, it } from 'vitest';
import { arrFileMediaInfoSchema } from '../src/schemas/release-block';
import { arrDownloadClientSchema, arrFolderSchema, arrIndexerClientSchema, systemStatusSchema } from '../src/schemas/common';
import { sonarrEpisodeSchema } from '../src/schemas/sonarr';
import { seerrRequestSchema } from '../src/schemas/seerr';

describe('fields the one-press Fix added to shared shapes', () => {
  it('reads odd media info as absent, and keeps the languages', () => {
    expect(arrFileMediaInfoSchema.parse({ audioLanguages: 'eng', runTime: 1272, audioStreamCount: '2', resolution: { w: 1 } })).toEqual({ audioLanguages: 'eng' });
    expect(arrFileMediaInfoSchema.parse({ runTime: '21:12', audioStreamCount: 2, resolution: '0x0' })).toEqual({ runTime: '21:12', audioStreamCount: 2, resolution: '0x0' });
    expect(arrFileMediaInfoSchema.parse({ videoDynamicRange: 'HDR', videoDynamicRangeType: 'DV' })).toEqual({ videoDynamicRangeType: 'DV' });
    expect(arrFileMediaInfoSchema.parse({ videoDynamicRangeType: 5 })).toEqual({});
  });

  it('reads odd minutes and finales of an episode as absent, and keeps the episode', () => {
    const episode = { id: 1, seriesId: 2, seasonNumber: 1, episodeNumber: 3, title: 'T', hasFile: false, monitored: true };
    expect(sonarrEpisodeSchema.parse({ ...episode, runtime: 61, finaleType: 'season' })).toEqual({ ...episode, runtime: 61, finaleType: 'season' });
    expect(sonarrEpisodeSchema.parse({ ...episode, runtime: '61', finaleType: 1 })).toEqual(episode);
  });

  it('reads an odd date or number of an episode, and an odd start time, as absent', () => {
    const episode = { id: 1, seriesId: 2, seasonNumber: 1, episodeNumber: 3, title: 'T', hasFile: false, monitored: true };
    expect(sonarrEpisodeSchema.parse({ ...episode, airDate: '2020-02-03', absoluteEpisodeNumber: 15 })).toEqual({ ...episode, airDate: '2020-02-03', absoluteEpisodeNumber: 15 });
    expect(sonarrEpisodeSchema.parse({ ...episode, airDate: 5, absoluteEpisodeNumber: 'x' })).toEqual(episode);
    expect(systemStatusSchema.parse({ appName: 'Sonarr', version: '4', startTime: '2026-12-31T05:53:17Z' }).startTime).toBe('2026-12-31T05:53:17Z');
    expect(systemStatusSchema.parse({ appName: 'Sonarr', version: '4', startTime: 5 }).startTime).toBeUndefined();
  });

  it('reads odd seasons of a Seerr request as absent, and keeps the request', () => {
    const request = { id: 1, type: 'tv', status: 2, createdAt: '2026-01-01', media: { mediaType: 'tv', status: 3 }, requestedBy: { id: 1 } };
    for (const seasons of ['all', [{ seasonNumber: 'one' }], [1]]) expect(seerrRequestSchema.parse({ ...request, seasons }).seasons).toBeUndefined();
    expect(seerrRequestSchema.parse({ ...request, seasons: [{ seasonNumber: 1 }] }).seasons).toEqual([{ seasonNumber: 1 }]);
  });
});

describe('what the Checked Swap reads about the download clients and a folder', () => {
  it('keeps which client is where, and drops its key and password', () => {
    const fields = [{ name: 'host', value: ' sab.downloads ' }, { name: 'port', value: 8080 }, { name: 'apiKey', value: 'secret' }, { name: 'password' }, { name: 'useSsl', value: false }];
    const read = arrDownloadClientSchema.parse({ id: 1, name: 'SABnzbd', implementation: 'Sabnzbd', enable: true, protocol: 'usenet', priority: 1, tags: [3], fields });
    expect(read).toEqual({ id: 1, name: 'SABnzbd', implementation: 'Sabnzbd', enabled: true, protocol: 'usenet', priority: 1, tags: [3], host: 'sab.downloads', port: 8080, category: null });
    const category = (value: unknown) => arrDownloadClientSchema.parse({ id: 1, name: 'x', implementation: 'x', enable: true, protocol: 'usenet', priority: 1, tags: [], fields: [{ name: 'tvCategory', value }] }).category;
    expect([category('sonarrtv'), category(' '), category(5)]).toEqual(['sonarrtv', null, null]);
    expect(arrDownloadClientSchema.parse({ id: 2, name: 'Folder', implementation: 'UsenetBlackhole', enable: false, protocol: 'usenet', priority: 2, tags: [], fields: [] })).toMatchObject({ enabled: false, host: null, port: null });
  });

  it('keeps only the client of an indexer', () => {
    expect(arrIndexerClientSchema.parse({ id: 4, downloadClientId: 2, fields: [{ name: 'apiKey', value: 'secret' }] })).toEqual({ downloadClientId: 2 });
  });

  it('reads a folder that is not there as empty', () => {
    expect(arrFolderSchema.parse({ parent: '/tv/' })).toEqual({ directories: [], files: [] });
    expect(arrFolderSchema.parse({ parent: '/', directories: [{ type: 'folder', name: 'S', path: '/tv/S/' }], files: [{ path: '/tv/a.mkv', size: 5 }] })).toEqual({ directories: ['/tv/S/'], files: [{ path: '/tv/a.mkv', size: 5 }] });
  });
});
