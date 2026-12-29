// OP1539 — Kavita 0.9.2 dropped `coverImage` from the series list (SeriesDto.HasCoverImage replaced
// it). Without care the first good sync after the sign-in fix would null every Kavita `cover_ref`, and
// every Kavita tile would drop to the KindIcon fallback. These tests pin the carry-over.
import { describe, expect, it } from 'vitest';
import type { KavitaSeries } from '@hnet/books';
import {
  fetchBooksSnapshot,
  kavitaCoverRef,
  normalizeKavitaSeries,
  type BooksSyncBundle,
  type ExistingKavitaEnrichment,
} from '../src/books';
import type { SyncLogger } from '../src/logger';

describe('kavitaCoverRef', () => {
  it('pre-0.9.2: the listed coverImage is the ref, as before', () => {
    expect(kavitaCoverRef({ id: 7, coverImage: 'v1_c1.png' }, 'old.png')).toBe('v1_c1.png');
  });
  it('0.9.2 with a cover: keeps the stored ref, or series<id> for a series new to the mirror', () => {
    expect(kavitaCoverRef({ id: 7, hasCoverImage: true }, 'v1_c1.png')).toBe('v1_c1.png');
    expect(kavitaCoverRef({ id: 7, hasCoverImage: true }, null)).toBe('series7');
    expect(kavitaCoverRef({ id: 7, hasCoverImage: true })).toBe('series7');
  });
  it('0.9.2 without a cover, or a list with neither field: null (the fallback tile)', () => {
    expect(kavitaCoverRef({ id: 7, hasCoverImage: false }, 'v1_c1.png')).toBeNull();
    expect(kavitaCoverRef({ id: 7 }, 'v1_c1.png')).toBeNull();
    expect(kavitaCoverRef({ id: 7, coverImage: null, hasCoverImage: null })).toBeNull();
  });
  it('normalizeKavitaSeries uses it', () => {
    const series = { id: 9, name: 'X', libraryId: 1, hasCoverImage: true } as KavitaSeries;
    expect(normalizeKavitaSeries(series, 'book', 'Books', 'https://k', null, undefined, undefined, 'v9_c9.png').coverRef).toBe('v9_c9.png');
    expect(normalizeKavitaSeries(series, 'book', 'Books', 'https://k').coverRef).toBe('series9');
  });
});

describe('fetchBooksSnapshot — a 0.9.2 series list keeps the stored cover refs', () => {
  it('carries each existing row\'s cover_ref and gives a new series series<id>', async () => {
    const listed = [
      { id: 102, name: 'Landlord', libraryId: 1, pages: 210, hasCoverImage: true, lastChapterAddedUtc: '2026-07-09T12:00:00' },
      { id: 103, name: 'Champion', libraryId: 1, pages: 230, hasCoverImage: false, lastChapterAddedUtc: '2026-07-10T12:00:00' },
      { id: 104, name: 'New after Dec 19', libraryId: 1, pages: 100, hasCoverImage: true, lastChapterAddedUtc: '2026-12-24T12:00:00' },
    ] as KavitaSeries[];
    const bundle = {
      kavitaPublicUrl: 'https://kavita.example',
      audiobookshelfPublicUrl: 'https://abs.example',
      kavita: {
        listLibraries: async () => [{ id: 1, name: 'Books', type: 2 }],
        listSeriesPage: async () => ({ items: listed, total: listed.length, hasAuthoritativeTotal: true }),
        getSeriesMetadata: async () => ({ summary: '', genres: [], publishers: [] }),
        listSeriesVolumes: async () => [],
      },
      audiobookshelf: { listLibraries: async () => [] },
    } as unknown as BooksSyncBundle;
    const data = { summary: null, genres: [], publisher: null, language: null, year: null, writers: [] };
    const existing = new Map<string, ExistingKavitaEnrichment>([
      ['102', { sourceUpdatedAt: new Date('2026-07-09T12:00:00'), metadataSyncedAt: new Date('2026-12-18T00:00:00Z'), data, heldBooks: [], coverRef: 'v2_c2.png' }],
      ['103', { sourceUpdatedAt: new Date('2026-07-10T12:00:00'), metadataSyncedAt: new Date('2026-12-18T00:00:00Z'), data, heldBooks: [], coverRef: 'v4_c4.png' }],
    ]);
    const snap = await fetchBooksSnapshot(bundle, undefined, { existingKavita: existing, metadataRefreshCap: 0 });
    const by = Object.fromEntries(snap.rows.map((r) => [r.externalId, r.coverRef]));
    expect(by).toEqual({ '102': 'v2_c2.png', '103': null, '104': 'series104' });
    expect(snap.syncedSources).toContain('kavita');
  });
});

describe('fetchBooksSnapshot — a sign-in that sees fewer Kavita libraries never tombstones them (OP1539)', () => {
  function bundleWith(libraries: Array<{ id: number; name: string; type: number }>): BooksSyncBundle {
    return {
      kavitaPublicUrl: 'https://kavita.example',
      audiobookshelfPublicUrl: 'https://abs.example',
      kavita: {
        listLibraries: async () => libraries,
        listSeriesPage: async (libraryId: number) => ({
          items: [{ id: libraryId * 100, name: `S${libraryId}`, libraryId, hasCoverImage: true }] as KavitaSeries[],
          total: 1,
          hasAuthoritativeTotal: true,
        }),
        getSeriesMetadata: async () => ({ summary: '', genres: [], publishers: [] }),
        listSeriesVolumes: async () => [],
      },
      audiobookshelf: { listLibraries: async () => [] },
    } as unknown as BooksSyncBundle;
  }
  const data = { summary: null, genres: [], publisher: null, language: null, year: null, writers: [] };
  const existing = new Map<string, ExistingKavitaEnrichment>([
    ['100', { sourceUpdatedAt: null, metadataSyncedAt: null, data, libraryId: '1' }],
    ['200', { sourceUpdatedAt: null, metadataSyncedAt: null, data, libraryId: '2' }],
  ]);

  it('a held library missing from the listing → its rows are protected, Kavita still synced, an error is logged', async () => {
    const errors: string[] = [];
    const logger: SyncLogger = { info: () => {}, warn: () => {}, error: (msg) => void errors.push(msg) };
    const snap = await fetchBooksSnapshot(bundleWith([{ id: 1, name: 'Books', type: 2 }]), logger, {
      existingKavita: existing,
      metadataRefreshCap: 0,
    });
    expect(snap.syncedSources).toContain('kavita');
    expect(snap.protectedLibraries).toEqual([{ source: 'kavita', libraryId: '2' }]);
    expect(snap.rows.map((r) => r.externalId)).toEqual(['100']);
    expect(errors.some((m) => m.includes('missing from the listing'))).toBe(true);
  });

  it('a held library that turned into a type the app skips counts as missing too', async () => {
    const snap = await fetchBooksSnapshot(
      bundleWith([{ id: 1, name: 'Books', type: 2 }, { id: 2, name: 'Comics', type: 0 }]),
      undefined,
      { existingKavita: existing, metadataRefreshCap: 0 },
    );
    expect(snap.protectedLibraries).toEqual([{ source: 'kavita', libraryId: '2' }]);
  });

  it('every held library listed → Kavita complete as before', async () => {
    const snap = await fetchBooksSnapshot(
      bundleWith([{ id: 1, name: 'Books', type: 2 }, { id: 2, name: 'Comics', type: 1 }]),
      undefined,
      { existingKavita: existing, metadataRefreshCap: 0 },
    );
    expect(snap.syncedSources).toContain('kavita');
    expect(snap.protectedLibraries).toEqual([]);
  });
});
