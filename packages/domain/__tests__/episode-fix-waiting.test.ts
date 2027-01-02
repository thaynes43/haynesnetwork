// DESIGN-055 D-16 (OpenProject #1646) — what else is waiting for the episode, by Sonarr's queue, its history and the download clients.
import type { ArrReleaseHistoryRecord, SonarrQueueRecord } from '@hnet/arr';
import { describe, expect, it } from 'vitest';
import type { FixJob } from '../src/index';
import { nameMayBeFor, waitingForEpisode, type WaitingInput } from '../src/episode-fix-waiting';

const now = new Date('2027-01-01T12:00:00Z');
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
const E = { id: 103, seasonNumber: 1, episodeNumber: 3 };
const of = (o: Partial<WaitingInput> = {}) => waitingForEpisode({ show: ['Some Show', 'Another Name'], seriesId: 77, episodes: [E], queue: [], history: [], jobs: [], now, ...o }).map((w) => [w.from, w.id]);
const q = (o: Partial<SonarrQueueRecord>) => ({ id: 1, seriesId: 77, episodeId: 103, seasonNumber: 1, downloadId: 'q1', title: 'x', status: 'completed', trackedDownloadState: 'importPending', trackedDownloadStatus: 'ok', ...o }) as SonarrQueueRecord;
const h = (o: Partial<ArrReleaseHistoryRecord>) => ({ id: 1, eventType: 'grabbed', date: ago(60).toISOString(), downloadId: 'j1', episodeId: 103, sourceTitle: 'x', ...o }) as ArrReleaseHistoryRecord;
const job = (o: Partial<FixJob> = {}): FixJob => ({ id: 'j1', name: 'Some.Show.S01E03.720p-THEIRS', ...o });

describe('a name', () => {
  it.each([
    ['Some.Show.S01E03.1080p.WEB-DL-X', true],
    ['Some.Show.2019.S01E03.1080p.WEB-DL-X', true],
    ['Some.Show.US.S01E02E03.720p-X', true],
    ['another name 1x03 hdtv', true],
    ['Some.Show.S01.1080p.WEB-DL-X', true],
    ['Some.Show.S01-S03.1080p.WEB-DL-X', true],
    ['Some.Show.S01E04.1080p.WEB-DL-X', false],
    ['Some.Show.S02E03.1080p.WEB-DL-X', false],
    ['Some.Show.S02.1080p.WEB-DL-X', false],
    ['Some.Show.After.Dark.S01E03.1080p-X', false],
    ['Some.Other.Show.S01E03.1080p-X', false],
    ['Some.Show.The.Movie.2019.1080p-X', false],
    ['a1b2c3d4e5f6', false],
  ])('%s: %s', (name, may) => {
    expect(nameMayBeFor(name, ['Some Show', 'Another Name'], [E])).toBe(may);
  });
});

describe("Sonarr's queue", () => {
  it.each([
    ['about to be imported', {}, true],
    ['held back', { trackedDownloadStatus: 'warning' }, true],
    ['paused', { status: 'paused', trackedDownloadState: 'downloading' }, true],
    ['of the season, and matched to no episode', { episodeId: undefined }, true],
    ['of another season, and matched to no episode', { episodeId: undefined, seasonNumber: 2 }, false],
    ['of another episode', { episodeId: 104 }, false],
    ['of another show', { seriesId: 78 }, false],
    ['failed', { status: 'failed' }, false],
    ['imported', { trackedDownloadState: 'imported' }, false],
    ['ignored', { trackedDownloadState: 'ignored' }, false],
  ])('%s: %s', (_, o, waits) => {
    expect(of({ queue: [q(o as Partial<SonarrQueueRecord>)] })).toEqual(waits ? [['queue', 'q1']] : []);
  });
  it('does not count our own', () => expect(of({ queue: [q({})], ours: ['q1'] })).toEqual([]));
});

describe("Sonarr's history", () => {
  it('counts a grab for 10 minutes, and after that for as long as a client lists it', () => {
    expect(of({ history: [h({ date: ago(9).toISOString() })] })).toEqual([['history', 'j1']]);
    expect(of({ history: [h({ date: ago(11).toISOString() })] })).toEqual([]);
    expect(of({ history: [h({})], jobs: [job({ name: 'a1b2c3' })] })).toEqual([['history', 'j1']]);
  });
  it.each(['downloadFolderImported', 'downloadFailed', 'downloadIgnored'])('does not count one that is over: %s', (eventType) => {
    expect(of({ history: [h({ date: ago(1).toISOString() }), h({ id: 2, eventType })], jobs: [job()] })).toEqual([]);
  });
  it('counts one of two episodes of which only the other was imported', () => {
    expect(of({ history: [h({}), h({ id: 2, episodeId: 104 }), h({ id: 3, episodeId: 104, eventType: 'downloadFolderImported' })], jobs: [job()] })).toEqual([['history', 'j1']]);
  });
});

describe('a job that only a client knows', () => {
  it('counts by its name', () => expect(of({ jobs: [job()] })).toEqual([['client', 'j1']]));
  it('does not count when it failed, is ours, or is for another episode', () => {
    expect(of({ jobs: [job({ failed: true })] })).toEqual([]);
    expect(of({ jobs: [job()], ours: ['j1'] })).toEqual([]);
    expect(of({ jobs: [job({ name: 'Some.Show.S01E04.720p-THEIRS' })] })).toEqual([]);
  });
  it('is what Sonarr says of it, whatever its name says: sent for another episode, or in the queue for one', () => {
    expect(of({ jobs: [job()], history: [h({ episodeId: 104 })] })).toEqual([]);
    expect(of({ jobs: [job()], queue: [q({ downloadId: 'j1', episodeId: 104 })] })).toEqual([]);
  });
});
