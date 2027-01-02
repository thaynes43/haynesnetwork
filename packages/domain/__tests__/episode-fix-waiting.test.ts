// DESIGN-055 D-16 (OpenProject #1646) — what else is waiting for the episode, by Sonarr's queue, its history and the download clients.
import type { ArrReleaseHistoryRecord, SonarrQueueRecord } from '@hnet/arr';
import { describe, expect, it } from 'vitest';
import type { FixJob } from '../src/index';
import { FIX_RIVAL_RUNS_MS, importedWhole, nameMayBeFor, sonarrPassedOver, waitingForEpisode, type NamedEpisode, type NamedShow, type WaitingDownload, type WaitingInput } from '../src/episode-fix-waiting';

const now = new Date('2027-01-01T12:00:00Z');
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
const SHOW: NamedShow = { titles: ['Some Show', 'Another Name'], year: 2020 };
const E = { id: 103, seasonNumber: 1, episodeNumber: 3 };
const of = (o: Partial<WaitingInput> = {}) => waitingForEpisode({ show: SHOW, seriesId: 77, episodes: [E], queue: [], history: [], jobs: [], now, ...o }).map((w) => [w.from, w.id]);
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
    // Two or more episodes in one, and the numbers written apart.
    ['Some.Show.S01E01-E04.1080p-X', true],
    ['Some.Show.S01E01-04.1080p-X', true],
    ['Some.Show.S01E01-S01E04.1080p-X', true],
    ['Some.Show.S01E01-02.1080p-X', false],
    ['Some.Show.1x01-04.720p-X', true],
    ['Some.Show.S01.E03.1080p-X', true],
    ['Some.Show.S01E04-720p-X', false],
    // Whole seasons.
    ['Some.Show.S01-03.1080p-X', true],
    ['Some.Show.S02-04.1080p-X', false],
    ['Some.Show.S01-1080p-X', true],
    ['Some.Show.Season.1.1080p-X', true],
    ['Some Show Seasons 1-3 1080p', true],
    ['Some.Show.Season.2.1080p-X', false],
    ['Some.Show.Season.1.Episode.3.1080p-X', true],
    ['Some.Show.Season.1.Episode.4.1080p-X', false],
    ['Some.Show.COMPLETE.S01.1080p-X', true],
    ['Some.Show.S01.COMPLETE.1080p-X', true],
    ['Some.Show.COMPLETE.S02.1080p-X', false],
    ['Some.Show.The.Complete.Series.1080p-X', true],
    ['Some.Show.COMPLETE.1080p-X', true],
    ['Some.Show.1080p.WEB-DL-X', false],
    // In front of the title.
    ['[GROUP] Some Show - S01E03 [1080p]', true],
    ['[001+132] - Some.Show.2020.S01.1080p-X', true],
    ['www.some-site.org - Some.Show.S01E03.1080p-X', true],
    ['grp-some.show.s01e03.720p', true],
    ['Fear.Some.Show.S01E03.1080p-X', false],
    // The date it aired, in any order.
    ['Some.Show.2020.02.03.1080p-X', true],
    ['Some Show 03-02-2020 720p', true],
    ['Some.Show.2020.02.04.1080p-X', false],
    // As old scene names count.
    ['some.show.103.hdtv-x', true],
    ['some.show.104.hdtv-x', false],
    // The year and the country.
    ['Some.Show.1999.S01E03.1080p-X', false],
    ['Some Show (1999) - S01E03', false],
    ['Some.Show.2020.S01E03.1080p-X', true],
    ['Some Show (2020) (82505) - S01E03 - The Third Story', true],
  ])('%s: %s', (name, may) => {
    expect(nameMayBeFor(name, SHOW, [{ ...E, airDate: '2020-02-03', absoluteEpisodeNumber: 15 }])).toBe(may);
  });
});

describe('whose name it is', () => {
  const may = (name: string, show: NamedShow, e: Partial<NamedEpisode> = {}) => nameMayBeFor(name, show, [{ ...E, ...e }]);
  it('goes by the year in the title before the one of Sonarr, and takes the year in which the episode aired', () => {
    expect(may('Bluey.2018.S01E03-X', { titles: ['Bluey (1976)'], year: 1976 })).toBe(false);
    expect(may('Bluey.1976.S01E03-X', { titles: ['Bluey (1976)'], year: 1976 })).toBe(true);
    expect(may('Bluey.S01E03-X', { titles: ['Bluey (1976)'], year: 1976 })).toBe(true);
    // Live: Peppa Pig is from 2004, and releases of its third season say 2009.
    expect(may('Peppa.Pig.2009.S01E03-X', { titles: ['Peppa Pig'], year: 2004 }, { airDate: '2009-05-04' })).toBe(true);
    expect(may('Peppa.Pig.2009.S01E03-X', { titles: ['Peppa Pig'], year: 2004 }, { airDate: '2004-05-31' })).toBe(false);
    expect(may('Some.Show.1999.S01E03-X', { titles: ['Some Show'], year: 0 })).toBe(true);
  });
  it('goes by the country when both have one', () => {
    expect(may('The.Office.UK.S01E03-X', { titles: ['The Office (US)'], year: 2005 })).toBe(false);
    expect(may('The.Office.US.S01E03-X', { titles: ['The Office (US)'], year: 2005 })).toBe(true);
    expect(may('The.Office.US.S01E03-X', { titles: ['The Office'], year: 2005 })).toBe(true);
    expect(may('This.Is.Us.S01E03-X', { titles: ['This Is Us'], year: 2016 })).toBe(true);
  });
  it('compares titles as Sonarr does', () => {
    expect(may('Law.Order.S01E03-X', { titles: ['Law & Order'] })).toBe(true);
    expect(may('Marvels.Agents.of.S.H.I.E.L.D.S01E03-X', { titles: ["Marvel's Agents of S.H.I.E.L.D."] })).toBe(true);
    expect(may('1923.S01E03.1080p-X', { titles: ['1923'], year: 2022 })).toBe(true);
    expect(may('1883.S01E03.1080p-X', { titles: ['1923'], year: 2022 })).toBe(false);
  });
  it.each([
    ['[Group] Some Show - 15 [1080p]', true],
    ['[Group] Some Show - 15v2 (1080p)', true],
    ['Some.Show.E15.1080p-X', true],
    ['[Group] Some Show - 01-24 [1080p]', true],
    ['[Group] Some Show - 16 [1080p]', false],
    ['[Group] Some Other Show - 15 [1080p]', false],
    ['[Group] Some Show S02 - 15 [1080p]', false],
  ])('a number alone counts through all seasons: %s: %s', (name, is) => {
    expect(may(name, { titles: ['Some Show'] }, { absoluteEpisodeNumber: 15 })).toBe(is);
  });
});

it('a number alone is no evidence when Sonarr has none for the episode', () => expect(nameMayBeFor('Some Show - 15 [1080p]', SHOW, [E])).toBe(false));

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
  it('has the last word on a download of this episode that it lists: failed, imported or ignored is over, whatever the history and the client still say', () => {
    for (const o of [{ status: 'failed' }, { trackedDownloadState: 'imported' }, { trackedDownloadState: 'ignored' }]) expect(of({ queue: [q({ ...o, downloadId: 'j1' } as Partial<SonarrQueueRecord>)], history: [h({})], jobs: [job()] })).toEqual([]);
  });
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
    expect(of({ history: [h({ date: ago(1).toISOString() }), h({ id: 3, episodeId: 104, eventType: 'downloadFolderImported' })] })).toEqual([['history', 'j1']]);
  });
});

describe('a grab that Sonarr sent to a client this app cannot read', () => {
  const torrent = h({ downloadClientName: 'qBittorrent' });
  it('counts without a job, until this episode is imported from it', () => {
    expect(of({ history: [torrent], unread: ['qBittorrent'] })).toEqual([['history', 'j1']]);
    expect(of({ history: [torrent] })).toEqual([]);
    expect(of({ history: [torrent, h({ id: 2, eventType: 'downloadFolderImported' })], unread: ['qBittorrent'] })).toEqual([]);
    expect(of({ history: [torrent, h({ id: 2, episodeId: 104, eventType: 'downloadFolderImported' })], unread: ['qBittorrent'] })).toEqual([['history', 'j1']]);
  });
});

describe('a download that Sonarr is through with', () => {
  it('counts when the queue has it for its other episodes alone', () => {
    const others = { queue: [q({ downloadId: 'j1', episodeId: 102 })], history: [h({}), h({ episodeId: 102 }), h({ eventType: 'downloadFolderImported', episodeId: 102 })] };
    expect(of(others)).toEqual([['history', 'j1']]);
    expect(of({ ...others, history: [...others.history, h({ eventType: 'downloadFolderImported' })] })).toEqual([]);
    // Sonarr has it, and never sent for it for this episode: then its name says nothing.
    expect(of({ queue: others.queue, history: [h({ episodeId: 102 })], jobs: [job()] })).toEqual([]);
  });
  it('was imported onto every episode it was sent for', () => {
    const both = [h({}), h({ id: 2, episodeId: 104 })];
    const onto = (episodeId: number) => h({ id: 10 + episodeId, episodeId, eventType: 'downloadFolderImported' });
    expect([importedWhole(both, 'j1'), importedWhole([...both, onto(104)], 'j1'), importedWhole([...both, onto(104), onto(103)], 'j1'), importedWhole([onto(104)], 'j1')]).toEqual([false, false, true, true]);
  });
});

describe('a job that only a client knows', () => {
  it('does not count in a category that Sonarr does not look at, unless Sonarr has sent for it', () => {
    expect(of({ jobs: [{ ...job(), notSonarrs: true }] })).toEqual([]);
    expect(of({ jobs: [{ ...job(), notSonarrs: true }], history: [h({})] })).toEqual([['history', 'j1']]);
  });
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

describe('one that Sonarr does not list', () => {
  const w = (o: Partial<WaitingDownload>): WaitingDownload => ({ id: 'j1', title: 'x', from: 'client', placed: false, ...o });
  const past = (o: Partial<WaitingDownload>, up = [ago(600)]) => sonarrPassedOver(w(o), { now, up });
  it('was passed over 10 minutes after it was done', () => {
    expect(past({ finishedAt: ago(9) })).toBe(false);
    expect(past({ finishedAt: ago(10) })).toBe(true);
    expect(past({ from: 'history', grabbedAt: ago(5_000), finishedAt: ago(10) })).toBe(true);
  });
  it('was not while Sonarr was away, and for 10 minutes after that', () => {
    expect(past({ finishedAt: ago(300) }, [ago(600), ago(9)])).toBe(false);
    expect(past({ finishedAt: ago(300) }, [ago(600), ago(10)])).toBe(true);
  });
  it('while it runs: one of Sonarr is given 12 hours, and one that only a client knows is waited for', () => {
    expect(past({ from: 'history', grabbedAt: new Date(now.getTime() - FIX_RIVAL_RUNS_MS + 1) })).toBe(false);
    expect(past({ from: 'history', grabbedAt: new Date(now.getTime() - FIX_RIVAL_RUNS_MS) })).toBe(true);
    expect(past({})).toBe(false);
  });
  it('never when it is in the queue', () => expect(past({ from: 'queue', finishedAt: ago(5_000) })).toBe(false));
});
