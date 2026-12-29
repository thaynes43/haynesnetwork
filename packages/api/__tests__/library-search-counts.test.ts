// DESIGN-026 D-12: library.searchCounts, "which of my tabs would find this?". The counts must agree with what each
// tab's own search shows, and a tab the caller cannot open must not appear at all, not even as a zero.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import {
  plexLibraries,
  users,
  SEEDED_PLEX_SERVER_IDS,
  type SectionPermissionLevel,
} from '@hnet/db';
import {
  assignRole,
  createRole,
  linkIntegration,
  setRoleLibraries,
  syncBooks,
  syncFormatPairs,
  syncGoodreadsIntegration,
  syncPlexMatches,
  tombstoneMissingItems,
  upsertPlexLibraries,
  type BooksItemInput,
} from '@hnet/domain';
import {
  bootMigratedDb,
  caller,
  createUser,
  makeCtx,
  seedMediaItem,
  sessionUser,
  type Caller,
  type TestDb,
} from './helpers';

let t: TestDb;
let moviesRole: string;
let noneRole: string;

const book = (
  source: 'kavita' | 'audiobookshelf',
  mediaKind: 'book' | 'audiobook' | 'comic',
  title: string,
  author: string,
): BooksItemInput => ({
  source,
  mediaKind,
  externalId: `${mediaKind}-${title}`,
  libraryId: '1',
  libraryName: 'Books',
  title,
  sortTitle: title.toLowerCase(),
  author,
  narrator: null,
  seriesName: null,
  year: null,
  releasedAt: null,
  genres: [],
  coverRef: null,
  deepLinkUrl: 'https://books.example.com/1',
  pageCount: null,
  wordCount: null,
  durationSeconds: null,
  sizeBytes: null,
  // What the pairing pass reads: the one book this row holds.
  attrs: { heldBooks: [{ title, author, isbn: null }] },
  sourceAddedAt: null,
  sourceUpdatedAt: null,
});

async function libraryId(sectionKey: string): Promise<string> {
  const [row] = await t.db
    .select({ id: plexLibraries.id })
    .from(plexLibraries)
    .where(
      and(
        eq(plexLibraries.serverId, SEEDED_PLEX_SERVER_IDS.haynestower),
        eq(plexLibraries.sectionKey, sectionKey),
      ),
    );
  return row!.id;
}

async function callerFor(
  roleId: string | 'admin' | null,
  books: SectionPermissionLevel = 'disabled',
): Promise<Caller> {
  const user = await createUser(t.db, roleId === 'admin' ? { admin: true } : {});
  if (roleId !== null && roleId !== 'admin') {
    await assignRole({
      db: t.db,
      userId: user.id,
      toRoleId: roleId,
      initiator: { id: null, kind: 'system' },
    });
  }
  const [fresh] = await t.db.select().from(users).where(eq(users.id, user.id));
  return caller(makeCtx(t.db, sessionUser(fresh!, { books })));
}

beforeAll(async () => {
  t = await bootMigratedDb();
  await upsertPlexLibraries({
    db: t.db,
    slug: 'haynestower',
    libraries: [
      { sectionKey: '1', name: 'HNet Movies', mediaType: 'movie' },
      { sectionKey: '2', name: 'HNet TV', mediaType: 'show' },
      { sectionKey: '3', name: 'HNet Kids Movies', mediaType: 'movie' },
    ],
  });
  const [moviesLib, tvLib, kidsLib] = [
    await libraryId('1'),
    await libraryId('2'),
    await libraryId('3'),
  ];

  const dune = await seedMediaItem(t.db, 'radarr', { title: 'Dune', onDiskFileCount: 1 });
  const partTwo = await seedMediaItem(t.db, 'radarr', {
    title: 'Dune: Part Two',
    onDiskFileCount: 1,
  });
  // Wanted, so it has no Plex match yet.
  const wanted = await seedMediaItem(t.db, 'radarr', { title: 'Dune Messiah', onDiskFileCount: 0 });
  // Same title in a second movie library. Its tab is open to anyone with a movie library, the title is not.
  const kids = await seedMediaItem(t.db, 'radarr', { title: 'Dune for Kids', onDiskFileCount: 1 });
  await seedMediaItem(t.db, 'radarr', { title: 'Dune Drifter' });
  // "Dune Drifter" is gone from Radarr: the sync did not see it.
  const live = [dune, partTwo, wanted, kids].map((m) => m.arrItemId);
  await tombstoneMissingItems({ db: t.db, arrKind: 'radarr', seenArrItemIds: live });
  const prophecy = await seedMediaItem(t.db, 'sonarr', {
    title: 'Dune: Prophecy',
    onDiskFileCount: 6,
  });
  await seedMediaItem(t.db, 'lidarr', { title: 'Amélie Soundtrack', onDiskFileCount: 1 });
  await syncPlexMatches({
    db: t.db,
    matches: [
      { mediaItemId: dune.id, plexLibraryId: moviesLib, ratingKey: '1', matchedVia: 'tmdb' },
      { mediaItemId: partTwo.id, plexLibraryId: moviesLib, ratingKey: '2', matchedVia: 'tmdb' },
      { mediaItemId: kids.id, plexLibraryId: kidsLib, ratingKey: '4', matchedVia: 'tmdb' },
      { mediaItemId: prophecy.id, plexLibraryId: tvLib, ratingKey: '3', matchedVia: 'tvdb' },
    ],
    scopedLibraryIds: [moviesLib, tvLib, kidsLib],
  });
  await syncBooks({
    db: t.db,
    rows: [
      book('kavita', 'book', 'Dune', 'Frank Herbert'),
      book('audiobookshelf', 'audiobook', 'Heretics of Dune', 'Frank Herbert'),
      book('kavita', 'comic', 'Dune: House Atreides', 'Brian Herbert'),
      book('kavita', 'book', 'Hyperion', 'Dan Simmons'),
      // One work in two formats: one tile on the wall, so one match.
      book('kavita', 'book', 'Emma', 'Jane Austen'),
      book('audiobookshelf', 'audiobook', 'Emma', 'Jane Austen'),
    ],
    syncedSources: ['kavita', 'audiobookshelf'],
  });
  expect((await syncFormatPairs({ db: t.db })).added).toBe(1);

  // Wanted books and comics are tiles on the walls too: one per request, before anything has landed.
  const reader = await createUser(t.db, {});
  const { integration } = await linkIntegration({
    db: t.db,
    userId: reader.id,
    provider: 'goodreads',
    externalUserId: '1001',
    profileRef: '1001',
    actorId: reader.id,
  });
  const want = (externalBookId: string, title: string, author: string, isComic: boolean) => ({
    shelf: 'to-read' as const,
    externalBookId,
    title,
    author,
    isbn: null,
    gbVolumeId: isComic ? null : `gb-${externalBookId}`,
    coverUrl: null,
    shelvedAt: new Date('2026-07-10T00:00:00Z'),
    isComic,
  });
  await syncGoodreadsIntegration({
    db: t.db,
    integrationId: integration.id,
    items: [
      want('w1', 'Children of Dune', 'Frank Herbert', false),
      want('w2', 'Dune: The Waters of Kanly', 'Brian Herbert', true),
    ],
    syncedShelves: ['to-read', 'currently-reading', 'read', 'did-not-finish'],
    pacer: async () => {},
  });

  moviesRole = (await createRole({ db: t.db, name: 'movies-only', actorId: null })).roleId;
  await setRoleLibraries({ db: t.db, roleId: moviesRole, libraryIds: [moviesLib], actorId: null });
  noneRole = (await createRole({ db: t.db, name: 'no-libraries', actorId: null })).roleId;
});

afterAll(async () => {
  await t?.stop();
});

describe('library.searchCounts', () => {
  it('counts every tab for an admin, tombstones excluded', async () => {
    const api = await callerFor('admin');
    expect((await api.library.searchCounts({ query: 'dune' })).counts).toEqual({
      movies: 4,
      tv: 1,
      music: 0,
      books: 3,
      comics: 2,
    });
  });

  const QUERIES = ['dune', 'DUNE:', 'amelie', 'herbert', 'emma', '100%', 'nothing like this'];
  const wallCounts = async (api: Caller, query: string, tabs: string[]) => {
    const arr = async (arrKind: 'radarr' | 'sonarr' | 'lidarr') =>
      (await api.ledger.search({ query, arrKind, limit: 100 })).items.length;
    const books = async (mediaKind: 'book' | 'comic') =>
      (await api.books.search({ query, mediaKind, limit: 100 })).items.length;
    const all: Record<string, () => Promise<number>> = {
      movies: () => arr('radarr'),
      tv: () => arr('sonarr'),
      music: () => arr('lidarr'),
      books: () => books('book'),
      comics: () => books('comic'),
    };
    const out: Record<string, number> = {};
    for (const tab of tabs) out[tab] = await all[tab]!();
    return out;
  };

  it('agrees with what each tab shows for the same search', async () => {
    const api = await callerFor('admin');
    for (const query of QUERIES) {
      const { counts } = await api.library.searchCounts({ query });
      expect({ query, ...counts }).toEqual({
        query,
        ...(await wallCounts(api, query, ['movies', 'tv', 'music', 'books', 'comics'])),
      });
    }
  });

  it('agrees for a role that has only some of the movie libraries', async () => {
    const api = await callerFor(moviesRole, 'read_only');
    for (const query of [...QUERIES, 'for kids']) {
      const { counts } = await api.library.searchCounts({ query });
      expect({ query, ...counts }).toEqual({
        query,
        ...(await wallCounts(api, query, ['movies', 'books', 'comics'])),
      });
    }
    // The tab is open, the title is not: it counts as nothing, and does not show up as "1 match".
    expect((await api.library.searchCounts({ query: 'for kids' })).counts.movies).toBe(0);
  });

  it('counts a book held in both formats once, and a wanted book like any other tile', async () => {
    const api = await callerFor('admin');
    expect((await api.library.searchCounts({ query: 'emma' })).counts.books).toBe(1);
    expect((await api.library.searchCounts({ query: 'children of dune' })).counts.books).toBe(1);
    expect((await api.library.searchCounts({ query: 'kanly' })).counts.comics).toBe(1);
  });

  it('leaves out every tab the caller cannot open, rather than reporting a zero', async () => {
    const movies = await callerFor(moviesRole);
    expect((await movies.library.searchCounts({ query: 'dune' })).counts).toEqual({ movies: 3 });
    const none = await callerFor(noneRole);
    expect((await none.library.searchCounts({ query: 'dune' })).counts).toEqual({});
  });

  it('includes Books and Comics only with the books section', async () => {
    const reader = await callerFor(moviesRole, 'read_only');
    expect((await reader.library.searchCounts({ query: 'dune' })).counts).toEqual({
      movies: 3,
      books: 3,
      comics: 2,
    });
  });

  it('refuses an empty or one-letter query, so a keystroke never scans the library', async () => {
    const api = await callerFor('admin');
    await expect(api.library.searchCounts({ query: ' ' })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    await expect(api.library.searchCounts({ query: ' d ' })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
  });
});
