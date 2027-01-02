// DESIGN-055 D-16 (OpenProject #1646) — what else is waiting for the episode, by Sonarr's queue, its history and the download clients.
import type { ArrReleaseHistoryRecord, SonarrQueueRecord } from '@hnet/arr';
import { describe, expect, it } from 'vitest';
import type { FixJob } from '../src/index';
import { FIX_RIVAL_RUNS_MS, importedWhole, lastWords, nameMayBeFor, newlySeen, sonarrPassedOver, waitingForEpisode, whatMayLand, type NamedEpisode, type NamedShow, type WaitingDownload, type WaitingInput } from '../src/episode-fix-waiting';

const now = new Date('2027-01-01T12:00:00Z');
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
const SHOW: NamedShow = { titles: ['Some Show', 'Another Name'], year: 2020 };
const E = { id: 103, seasonNumber: 1, episodeNumber: 3 };
const of = (o: Partial<WaitingInput> = {}) => waitingForEpisode({ show: SHOW, seriesId: 77, episodes: [E], queue: [], history: [], jobs: [], answered: ['SABnzbd'], now, ...o }).map((w) => [w.from, w.id]);
const q = (o: Partial<SonarrQueueRecord>) => ({ id: 1, seriesId: 77, episodeId: 103, seasonNumber: 1, downloadId: 'q1', title: 'x', status: 'completed', trackedDownloadState: 'importPending', trackedDownloadStatus: 'ok', ...o }) as SonarrQueueRecord;
const h = (o: Partial<ArrReleaseHistoryRecord>) => ({ id: 1, eventType: 'grabbed', date: ago(60).toISOString(), downloadId: 'j1', episodeId: 103, sourceTitle: 'x', downloadClientName: 'SABnzbd', ...o }) as ArrReleaseHistoryRecord;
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
    ['Some.Show.S01E01+E02+E03.1080p-X', true],
    ['Some.Show.S01E01,E02,E03.1080p-X', true],
    ['Some.Show.S01E01+E02.1080p-X', false],
    ['Some.Show.1x01x02x03.720p-X', true],
    ['Some.Show.1x01+1x02.720p-X', false],
    // Without a season, which Sonarr takes for the first.
    ['Some.Show.E03.1080p-X', true],
    ['Some.Show.Ep03.1080p-X', true],
    ['Some.Show.E01-E04.1080p-X', true],
    ['Some.Show.E04.1080p-X', false],
    ['Some.Show.Part.3.1080p-X', true],
    ['Some.Show.Part03.1080p-X', true],
    ['Some.Show.Part.Three.1080p-X', true],
    ['Some.Show.Part.4.1080p-X', false],
    ['Some.Show.3of8.1080p-X', true],
    ['Some.Show.4of8.1080p-X', false],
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
    ['Some.Show.20200203.1080p-X', true],
    ['Some.Show.20200204.1080p-X', false],
    ['Some.Show.Saison.1.1080p-X', true],
    ['Some.Show.Stagione.1.1080p-X', true],
    ['Some.Show.Stagione.2.1080p-X', false],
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
});

describe("Sonarr's history", () => {
  it('counts a grab for 10 minutes, and after that for as long as a client lists it', () => {
    expect(of({ history: [h({ date: ago(9).toISOString() })] })).toEqual([['history', 'j1']]);
    expect(of({ history: [h({ date: ago(11).toISOString() })] })).toEqual([]);
    expect(of({ history: [h({})], jobs: [job({ name: 'a1b2c3' })] })).toEqual([['history', 'j1']]);
  });
  it.each(['downloadFolderImported', 'downloadFailed', 'downloadIgnored'])('does not count one that is over: %s', (eventType) => {
    expect(of({ history: [h({ date: ago(60).toISOString() }), h({ id: 2, date: ago(11).toISOString(), eventType })], jobs: [job()] })).toEqual([]);
  });
  it('counts one of two episodes of which only the other was imported', () => {
    expect(of({ history: [h({}), h({ id: 2, episodeId: 104 }), h({ id: 3, episodeId: 104, eventType: 'downloadFolderImported' })], jobs: [job()] })).toEqual([['history', 'j1']]);
    expect(of({ history: [h({ date: ago(1).toISOString() }), h({ id: 3, date: ago(0).toISOString(), episodeId: 104, eventType: 'downloadFolderImported' })] })).toEqual([['history', 'j1']]);
  });
});

describe('a grab that Sonarr sent to a client this app cannot read', () => {
  const torrent = h({ downloadClientName: 'qBittorrent' });
  it('counts without a job, until this episode is imported from it', () => {
    expect(of({ history: [torrent] })).toEqual([['history', 'j1']]);
    expect(of({ history: [torrent], answered: ['SABnzbd', 'qBittorrent'] })).toEqual([]);
    expect(of({ history: [torrent, h({ id: 2, eventType: 'downloadFolderImported' })] })).toEqual([]);
    expect(of({ history: [torrent, h({ id: 2, episodeId: 104, eventType: 'downloadFolderImported' })] })).toEqual([['history', 'j1']]);
  });
  it('is not over because this run took another one out, and is when it took this one out', () => {
    const took = (id: string, minutes: number) => of({ history: [torrent], removed: [{ id, at: ago(minutes) }] });
    expect([took('j2', 5), took('j1', 5)]).toEqual([[['history', 'j1']], []]);
    // Sent for again after that.
    expect(took('j1', 90)).toEqual([['history', 'j1']]);
  });
});

describe('a download that Sonarr is through with', () => {
  it('counts when the queue has it for its other episodes alone', () => {
    const others = { queue: [q({ downloadId: 'j1', episodeId: 102 })], history: [h({}), h({ id: 2, episodeId: 102 }), h({ id: 3, eventType: 'downloadFolderImported', episodeId: 102 })] };
    expect(of(others)).toEqual([['history', 'j1']]);
    expect(of({ ...others, history: [...others.history, h({ id: 4, eventType: 'downloadFolderImported' })] })).toEqual([]);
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

/**
 * EVERY COMBINATION, against the rule in plain words. The answer "nothing waits" needs something that says so:
 *   1. Sonarr's history says last that it imported the download onto this episode. Then a queue that still has it does not matter.
 *   2. Sonarr's history says last that it failed or is ignored, and the queue has it as that too.
 *   3. The history says so alone, for 10 minutes or more, and the queue has not had the download since.
 *   4. The history says so, Sonarr does not list it, and the client that has to have it has answered and does not have it.
 *   5. It is open, Sonarr does not list it, the client that has to have it has answered and does not have it, and the grab is more than 10 minutes old.
 *   6. Nobody lists it, nobody can tell, the grab is more than 12 hours old, and this run has never seen it waiting.
 * Everything else waits. Open: the last word for this episode is "grabbed", whatever happened to other episodes or before that.
 */
describe('every combination', () => {
  const STORIES = {
    grabbed: ['grabbed'],
    imported: ['grabbed', 'downloadFolderImported'],
    'refused, and the other episode of the pack imported': ['grabbed'],
    failed: ['grabbed', 'downloadFailed'],
    ignored: ['grabbed', 'downloadIgnored'],
    'failed, then sent for again': ['grabbed', 'downloadFailed', 'grabbed'],
    'imported, then sent for again': ['grabbed', 'downloadFolderImported', 'grabbed'],
  } as const;
  type Story = keyof typeof STORIES;
  type Listed = 'not listed' | 'listed for this episode' | 'listed for another episode';
  const CLIENTS = ['answers and has it', 'answers and does not have it', 'silent', 'not readable', 'renamed, and has it', 'renamed, and does not have it', 'not named'] as const;
  const AGES = ['five minutes old', 'an hour old', 'five days old', 'five days old, and seen', 'five days old, and seen in the queue a minute ago'] as const;
  /** Where the word "failed" or "ignored" comes from, and when. In the history alone: somebody pressed "Mark as failed" there, and the queue goes on. */
  const WORD = ['also in the queue, three minutes ago', 'also in the queue, half an hour ago', 'in history alone, three minutes ago', 'in history alone, half an hour ago'] as const;
  const stories = Object.keys(STORIES) as Story[];
  const open = (story: Story) => STORIES[story].at(-1) === 'grabbed';

  interface Case {
    client: (typeof CLIENTS)[number];
    age: (typeof AGES)[number];
    word: (typeof WORD)[number];
  }
  const nothing = (story: Story, listed: Listed, { client, age, word }: Case): boolean => {
    if (story === 'imported') return true;
    const unlisted = listed === 'not listed';
    const gone = unlisted && client === 'answers and does not have it';
    const nobodyKnows = unlisted && ['silent', 'not readable', 'renamed, and does not have it', 'not named'].includes(client) && age === 'five days old';
    if (open(story)) return (gone && age !== 'five minutes old') || nobodyKnows;
    if (word.startsWith('also') && !unlisted) return true;
    return gone || nobodyKnows || (unlisted && word.endsWith('half an hour ago') && !age.endsWith('a minute ago'));
  };

  const OTHER = 102;
  const ask = (file: ReadonlyArray<{ id: number; story: Story }>, listedFor: number | null, { client, age, word }: Case) => {
    const at = age === 'five minutes old' ? 5 : age === 'an hour old' ? 60 : 5 * 24 * 60;
    const name = client === 'not named' ? undefined : client === 'not readable' ? 'qBittorrent' : client.startsWith('renamed') ? 'SAB before' : 'SABnzbd';
    let id = 0;
    const end = word.endsWith('three minutes ago') ? 3 : 30;
    const history = file.flatMap((e) => STORIES[e.story].map((eventType, i, all) => h({ id: (id += 1), date: ago(i === all.length - 1 && !open(e.story) ? end : at).toISOString(), episodeId: e.id, eventType, downloadClientName: name })));
    if (file.some((e) => e.story.startsWith('refused'))) for (const eventType of ['grabbed', 'downloadFolderImported']) history.push(h({ id: (id += 1), date: ago(at).toISOString(), episodeId: OTHER, eventType, downloadClientName: name }));
    // Sonarr gives the newest first.
    history.reverse();
    const dead = word.startsWith('also') && file.every((e) => !open(e.story) && e.story !== 'imported');
    return of({
      episodes: file.map((e) => ({ id: e.id, seasonNumber: 1, episodeNumber: e.id - 100 })),
      queue: listedFor === null ? [] : [q({ downloadId: 'j1', episodeId: listedFor, ...(dead ? { trackedDownloadState: 'failed' } : {}) })],
      history,
      jobs: client.endsWith('and has it') ? [job({ name: 'a1b2c3' })] : [],
      answered: client === 'silent' ? [] : ['SABnzbd'],
      seen: age.includes('seen') ? [{ id: 'j1', title: 'x', client: name ?? null, at: ago(at).toISOString(), listed: ago(age.endsWith('a minute ago') ? 1 : 60).toISOString() }] : [],
    });
  };
  const cases = CLIENTS.flatMap((client) => AGES.flatMap((age) => WORD.filter((word) => age !== 'five minutes old' || word.endsWith('three minutes ago')).map((word): Case => ({ client, age, word }))));
  const wrongOnes = (file: ReadonlyArray<{ id: number; story: Story }>) =>
    cases.flatMap((c) =>
      [null, ...file.map((e) => e.id), OTHER].flatMap((listedFor) => {
        const words = new Set<Story>(file.map((e) => e.story).filter((x) => x === 'failed' || x === 'ignored'));
        // The word is one of the download's. With an episode that is open or imported beside it the queue does not have it as failed.
        if (c.word.startsWith('also') && words.size > 0 && file.some((e) => !words.has(e.story))) return [];
        const want = file.every((e) => nothing(e.story, listedFor === null ? 'not listed' : listedFor === e.id ? 'listed for this episode' : 'listed for another episode', c));
        const got = ask(file, listedFor, c).length === 0;
        return got === want ? [] : [[...file.map((e) => e.story), listedFor ?? 'not listed', c.client, c.age, c.word, got ? 'nothing' : 'waits'].join(' | ')];
      }),
    );

  it('of a file with one episode', () => expect(stories.flatMap((story) => wrongOnes([{ id: 103, story }]))).toEqual([]));
  // Nothing waits for the file only when nothing waits for either of its episodes. Listed for one of them is "for another episode" for the other.
  it('of a file with two episodes', () => expect(stories.flatMap((a) => stories.flatMap((b) => wrongOnes([{ id: 103, story: a }, { id: 104, story: b }])))).toEqual([]));
});

describe('"failed" in the history alone', () => {
  const marked = (minutes: number, listed?: number, o: Partial<WaitingInput> = {}) =>
    of({
      history: [h({ date: ago(300).toISOString() }), h({ id: 2, date: ago(minutes).toISOString(), eventType: 'downloadFailed' })],
      jobs: [job()],
      ...(listed === undefined ? {} : { seen: [{ id: 'j1', title: 'x', client: 'SABnzbd', at: ago(200).toISOString(), listed: ago(listed).toISOString() }] }),
      ...o,
    }).length;
  it('ends it after 10 minutes, unless the queue has had it since, with two minutes between the two', () => {
    expect([marked(9.9), marked(10)]).toEqual([1, 0]);
    expect([marked(60, 61), marked(60, 58), marked(60, 57.9)]).toEqual([0, 0, 1]);
  });
  it('a job that lies in the client for good is no sign, and one that is gone from it is', () => {
    expect([marked(60, 90), marked(3, 90)]).toEqual([0, 1]);
    expect(marked(3, 90, { jobs: [] })).toBe(0);
  });
});

it('one that Sonarr sent for long ago, and that nobody can look up, counts while Sonarr does not reach a client, and is not written down', () => {
  const old = { history: [h({ date: ago(5 * 24 * 60).toISOString(), downloadClientName: 'qBittorrent' })] };
  expect([of(old), of({ ...old, away: true }), of({ ...old, away: true, answered: ['qBittorrent'] })]).toEqual([[], [['history', 'j1']], []]);
  const found = waitingForEpisode({ show: SHOW, seriesId: 77, episodes: [E], queue: [], jobs: [], answered: [], now, ...old, away: true });
  expect(newlySeen({ diagnosis: {} as never }, found, now)).toEqual([]);
});

it('when the queue last had it is kept, to the minute', () => {
  const listed: WaitingDownload = { id: 'j1', title: 'x', from: 'queue', placed: true, client: 'SABnzbd', listed: true };
  const at = (seen: object[], w: WaitingDownload) => newlySeen({ diagnosis: { seen } as never }, [w], now);
  const known = { id: 'j1', title: 'x', client: 'SABnzbd', at: ago(60).toISOString() };
  expect(at([], listed)).toEqual([{ id: 'j1', title: 'x', client: 'SABnzbd', at: now.toISOString(), listed: now.toISOString() }]);
  expect(at([known], listed)).toEqual([{ ...known, listed: now.toISOString() }]);
  expect(at([{ ...known, listed: ago(1).toISOString() }], listed)).toEqual([{ ...known, listed: now.toISOString() }]);
  expect(at([{ ...known, listed: ago(0.9).toISOString() }], listed)).toEqual([]);
  expect(at([known], { ...listed, from: 'history', listed: undefined })).toEqual([]);
});

describe('one that this run has seen', () => {
  const seen = (o: object = {}) => [{ id: 'j1', title: 'x', client: 'qBittorrent', at: ago(600).toISOString(), ...o }];
  it('counts to the end when Sonarr never sent for it, unless the client that had it has answered without it', () => {
    expect(of({ seen: seen() })).toEqual([['history', 'j1']]);
    expect(of({ seen: seen({ client: null }) })).toEqual([['history', 'j1']]);
    expect(of({ seen: seen({ client: 'SABnzbd' }) })).toEqual([]);
    expect(of({ seen: seen({ client: 'SABnzbd' }), jobs: [job({ name: 'a1b2c3' })] })).toEqual([['history', 'j1']]);
    expect(of({ seen: seen(), history: [h({ eventType: 'downloadFolderImported' })] })).toEqual([]);
    expect(of({ seen: seen(), queue: [q({ downloadId: 'j1', trackedDownloadState: 'imported' })] })).toEqual([]);
    expect(of({ seen: seen(), ours: ['j1'] })).toEqual([]);
  });
  it('by its name alone does not count when Sonarr has it for something else', () => {
    const byName = seen({ byName: true });
    expect(of({ seen: byName })).toEqual([['client', 'j1']]);
    expect(of({ seen: byName, queue: [q({ downloadId: 'j1', episodeId: 104 })] })).toEqual([]);
    expect(of({ seen: byName, history: [h({ episodeId: 104 })] })).toEqual([]);
  });
});

it('the last word is the one of the newest record, whatever the order of the list', () => {
  const rows = [h({ id: 3 }), h({ id: 1 }), h({ id: 2, eventType: 'downloadFailed' }), h({ id: 4, episodeId: 104, eventType: 'downloadIgnored' }), h({ id: 5, eventType: 'episodeFileDeleted' }), h({ id: 6, downloadId: 'j2', eventType: 'downloadFailed' })];
  expect([...lastWords(rows, 'j1')].sort()).toEqual([[103, 'grabbed'], [104, 'ignored']]);
});

it('a client that comes back between two reads is not missed: the health page is read before the queue', async () => {
  let away = true;
  const sonarr = {
    getSeriesById: async () => ({ title: 'Some Show', alternateTitles: [], year: 2020 }),
    listEpisodes: async () => [E],
    // Its list is from before the client came back.
    getQueue: async () => {
      away = false;
      return [];
    },
    getQueueAll: async () => [],
    getSeriesReleaseHistory: async () => [h({ downloadClientName: 'qBittorrent', date: ago(5 * 24 * 60).toISOString() })],
    listDownloadClients: async () => [],
    listHealth: async () => (away ? [{ source: 'DownloadClientStatusCheck' }] : []),
  };
  const ask = () => whatMayLand({ sonarr: sonarr as never, downloadClients: [], run: { seriesId: 77, episodeIds: [103], createdAt: ago(60), diagnosis: {} } as never, attempts: [], last: true, now });
  expect((await ask()).found.map((w) => w.id)).toEqual(['j1']);
  expect((await ask()).found).toEqual([]);
});
