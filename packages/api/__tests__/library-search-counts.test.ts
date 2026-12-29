// DESIGN-026 D-12: library.searchCounts, "which of my tabs would find this?". The counts must agree with what each
// tab's own search shows, and a tab the caller cannot open must not appear at all, not even as a zero.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import {
  mediaItems,
  plexLibraries,
  users,
  SEEDED_PLEX_SERVER_IDS,
  type SectionPermissionLevel,
} from '@hnet/db';
import {
  assignRole,
  createRole,
  setRoleLibraries,
  syncBooks,
  syncPlexMatches,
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
  attrs: {},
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
    ],
  });
  const [moviesLib, tvLib] = [await libraryId('1'), await libraryId('2')];

  const dune = await seedMediaItem(t.db, 'radarr', { title: 'Dune', onDiskFileCount: 1 });
  const partTwo = await seedMediaItem(t.db, 'radarr', {
    title: 'Dune: Part Two',
    onDiskFileCount: 1,
  });
  await seedMediaItem(t.db, 'radarr', { title: 'Dune Messiah', onDiskFileCount: 0 }); // wanted, no Plex match
  const gone = await seedMediaItem(t.db, 'radarr', { title: 'Dune Drifter' });
  await t.db
    .update(mediaItems)
    .set({ deletedFromArrAt: new Date() })
    .where(eq(mediaItems.id, gone.id));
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
      { mediaItemId: prophecy.id, plexLibraryId: tvLib, ratingKey: '3', matchedVia: 'tvdb' },
    ],
    scopedLibraryIds: [moviesLib, tvLib],
  });
  await syncBooks({
    db: t.db,
    rows: [
      book('kavita', 'book', 'Dune', 'Frank Herbert'),
      book('audiobookshelf', 'audiobook', 'Heretics of Dune', 'Frank Herbert'),
      book('kavita', 'comic', 'Dune: House Atreides', 'Brian Herbert'),
      book('kavita', 'book', 'Hyperion', 'Dan Simmons'),
    ],
    syncedSources: ['kavita', 'audiobookshelf'],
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
      movies: 3,
      tv: 1,
      music: 0,
      books: 2,
      comics: 1,
    });
  });

  it('agrees with what each tab shows for the same search', async () => {
    const api = await callerFor('admin');
    for (const query of ['dune', 'DUNE:', 'amelie', 'herbert', '100%', 'nothing like this']) {
      const { counts } = await api.library.searchCounts({ query });
      const arr = async (arrKind: 'radarr' | 'sonarr' | 'lidarr') =>
        (await api.ledger.search({ query, arrKind, limit: 100 })).items.length;
      const books = async (mediaKind: 'book' | 'comic') =>
        (await api.books.search({ query, mediaKind, limit: 100 })).items.length;
      expect({ query, ...counts }).toEqual({
        query,
        movies: await arr('radarr'),
        tv: await arr('sonarr'),
        music: await arr('lidarr'),
        books: await books('book'),
        comics: await books('comic'),
      });
    }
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
      books: 2,
      comics: 1,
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
