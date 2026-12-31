// DESIGN-005 D-26 — what a member's answer holds of an event, a title and the Activity lists, and that an admin still
// gets all of it. Every value below is made up.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { plexLibraries, SEEDED_PLEX_SERVER_IDS, users } from '@hnet/db';
import {
  assignRole,
  createRole,
  ingestLedgerEvents,
  recordNotification,
  setRoleLibraries,
  syncPlexMatches,
  upsertPlexLibraries,
  type LedgerEventInput,
} from '@hnet/domain';
import { memberEventPayload, memberTags } from '../src/member-fields';
import { bootMigratedDb, caller, createUser, makeCtx, seedMediaItem, sessionUser, type Caller, type TestDb } from './helpers';
import { historyPage, stubArrBundle } from './arr-stubs';

const HIDDEN = {
  email: 'someone@mail.example',
  plexName: 'plex-name-of-someone',
  seerrName: 'Seerr Display Name',
  seerrId: 7340021,
  client: 'SomeDownloadClient',
  downloadId: 'nzo_made_up_download',
  indexer: 'SomeIndexer (Prowlarr)',
  requesterId: '6b0f1c1e-0000-4000-8000-00000000abcd',
  folder: '/data/made-up-library',
};
const FILE = 'Made Up Show - S01E02 - Title WEBDL-1080p.mkv';
const MESSAGE = 'The replacement download failed.';

/** Every one of them that is somewhere in the answer. */
const found = (answer: unknown) => {
  const text = JSON.stringify(answer);
  return Object.entries(HIDDEN)
    .filter(([, value]) => text.includes(String(value)))
    .map(([name]) => name);
};

let t: TestDb;
let showId: string;
let member: Caller;
let admin: Caller;

const everything = {
  requestedBy: { id: HIDDEN.seerrId, email: HIDDEN.email, plexUsername: HIDDEN.plexName, displayName: HIDDEN.seerrName },
  requesterId: HIDDEN.requesterId,
  downloadClient: HIDDEN.client,
  downloadId: HIDDEN.downloadId,
  indexer: HIDDEN.indexer,
  files: [{ path: `${HIDDEN.folder}/a.mkv` }],
};

beforeAll(async () => {
  t = await bootMigratedDb();
  await upsertPlexLibraries({ db: t.db, slug: 'haynestower', libraries: [{ sectionKey: '2', name: 'TV', mediaType: 'show' }] });
  const [library] = await t.db
    .select({ id: plexLibraries.id })
    .from(plexLibraries)
    .where(and(eq(plexLibraries.serverId, SEEDED_PLEX_SERVER_IDS.haynestower), eq(plexLibraries.sectionKey, '2')));
  showId = (
    await seedMediaItem(t.db, 'sonarr', {
      title: 'Made Up Show',
      rootFolder: HIDDEN.folder,
      arrTags: ['mediarequests', `${HIDDEN.seerrId}-${HIDDEN.plexName}`],
    })
  ).id;
  await syncPlexMatches({
    db: t.db,
    matches: [{ mediaItemId: showId, plexLibraryId: library!.id, ratingKey: '1', matchedVia: 'tvdb' }],
    scopedLibraryIds: [library!.id],
  });

  const event = (n: number, e: Pick<LedgerEventInput, 'eventType' | 'source' | 'payload'>): LedgerEventInput => ({
    ...e,
    mediaItemId: showId,
    sourceEventId: `member-fields:${n}`,
    occurredAt: new Date(Date.UTC(2026, 0, n)),
  });
  await ingestLedgerEvents({
    db: t.db,
    source: 'sonarr',
    events: [
      event(1, { eventType: 'requested', source: 'seerr', payload: { ...everything } }),
      event(2, { eventType: 'grabbed', source: 'sonarr', payload: { ...everything, sourceTitle: 'Made.Up.Show.S01E02.1080p.WEB-GRP' } }),
      event(3, { eventType: 'deleted', source: 'sonarr', payload: { ...everything, sourceTitle: `${HIDDEN.folder}/Made Up Show/Season 01/${FILE}` } }),
      event(4, { eventType: 'fix_failed', source: 'app', payload: { ...everything, message: MESSAGE } }),
      // No writer does this: a message from anywhere but a failed Fix of ours is not shown, so it is not sent.
      event(5, { eventType: 'download_failed', source: 'sonarr', payload: { message: `Could not open ${HIDDEN.folder}/b.mkv` } }),
    ],
  });
  await recordNotification({ db: t.db, source: 'maintainerr', type: 'media_handled', title: 'Made Up Show', body: 'Handled', payload: { ...everything } });

  const { roleId } = await createRole({ db: t.db, name: 'tv', actorId: null });
  await setRoleLibraries({ db: t.db, roleId, libraryIds: [library!.id], actorId: null });
  const row = await createUser(t.db);
  await assignRole({ db: t.db, userId: row.id, toRoleId: roleId, initiator: { id: null, kind: 'system' } });
  const [asMember] = await t.db.select().from(users).where(eq(users.id, row.id));
  const inQueue = { id: 9, movieId: 77, title: 'Made.Up.Movie', status: 'downloading', size: 10, sizeleft: 5 };
  const { bundle } = stubArrBundle([
    { path: '/api/v3/queue', body: { page: 1, pageSize: 200, totalRecords: 1, records: [inQueue] } },
    { path: '/api/v1/queue', body: historyPage([]) },
    { path: /^\/api\/v[13]\/history$/, body: historyPage([]) },
  ]);
  member = caller(makeCtx(t.db, sessionUser(asMember!, { trash: 'read_only' }), bundle));
  admin = caller(makeCtx(t.db, sessionUser(await createUser(t.db, { admin: true })), bundle));
}, 120_000);

afterAll(async () => {
  await t?.stop();
});

describe('a title and its History (ledger.detail, ledger.events)', () => {
  it('a member gets the release name, the file name and our own message, and nothing else of an event', async () => {
    const detail = await member.ledger.detail({ id: showId });
    const page = await member.ledger.events({ mediaItemId: showId });
    expect(found(detail)).toEqual([]);
    expect(found(page)).toEqual([]);

    const shown = [{}, { message: MESSAGE }, { sourceTitle: FILE }, { sourceTitle: 'Made.Up.Show.S01E02.1080p.WEB-GRP' }, {}];
    expect(page.events.map((e) => e.payload)).toEqual(shown);
    expect(detail.events.map((e) => e.payload)).toEqual(shown);
    expect(detail.item.rootFolder).toBeNull();
    expect(detail.item.arrTags).toEqual(['mediarequests']);
  });

  it('an admin gets all of it', async () => {
    const detail = await admin.ledger.detail({ id: showId });
    const page = await admin.ledger.events({ mediaItemId: showId });
    const all = Object.keys(HIDDEN);
    expect(found(detail)).toEqual(all);
    expect(found(page)).toEqual(all);
    expect(detail.item.rootFolder).toBe(HIDDEN.folder);
    expect(detail.item.arrTags).toHaveLength(2);
    expect(page.events.find((e) => e.eventType === 'deleted')!.payload).toMatchObject({ ...everything, sourceTitle: `${HIDDEN.folder}/Made Up Show/Season 01/${FILE}` });
  });
});

describe('the Activity lists', () => {
  it('trash.activity: a member gets the notification without its payload, an admin with it', async () => {
    const [mine] = await member.trash.activity();
    expect(mine).toMatchObject({ title: 'Made Up Show', body: 'Handled', payload: {} });
    expect(found(mine)).toEqual([]);
    expect((await admin.trash.activity())[0]!.payload).toEqual(everything);
  });

  it("activity.list: the link to the app's own page is for admins, as on a failure's page", async () => {
    const link = async (who: Caller) => (await who.activity.list()).items.find((i) => i.id === 'arr:radarr:77');
    expect((await link(admin))!.downstreamUrl).toMatch(/^https?:/);
    expect((await link(member))!.downstreamUrl).toBeNull();
  });
});

describe('memberEventPayload', () => {
  const title = (sourceTitle: unknown) => memberEventPayload({ eventType: 'deleted', source: 'sonarr', payload: { sourceTitle } });

  it.each([
    ['/data/tv/Show/Season 1/a.mkv', 'a.mkv'],
    ['/data/tv/Show/Season 1/', 'Season 1'],
    ['C:\\tv\\Show\\a.mkv', 'a.mkv'],
    ['\\\\nas\\tv\\a.mkv', 'a.mkv'],
    ['Season 1/a.mkv', 'a.mkv'],
    ['Show.S01E01.1080p.WEB-GRP', 'Show.S01E01.1080p.WEB-GRP'],
    // A slash in a name is no path.
    ['AC/DC - Live (1992) FLAC', 'AC/DC - Live (1992) FLAC'],
  ])('%s', (from, to) => {
    expect(title(from)).toEqual({ sourceTitle: to });
  });

  it.each([[null], [3], [{ path: '/data/a.mkv' }], ['/'], ['']])('nothing for %j', (value) => {
    expect(title(value)).toEqual({});
  });
});

it('memberTags leaves out the tags that name a person', () => {
  expect(memberTags(['mediarequests', '12-someone', 'dnd', '4k', '90s-movies'])).toEqual(['mediarequests', 'dnd', '4k', '90s-movies']);
});
