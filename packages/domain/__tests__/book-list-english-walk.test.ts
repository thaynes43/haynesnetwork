// OP1567 — a native list request's English lookup walks Google Books' hits with the list's own identity check, so
// "Dune" is not refused on "Dune (Movie Tie-In)" when the next hit in the same answer is "Dune". Replays real Google
// Books answers (goodreads fixtures/google-books-editions.json) through the real client. No database, no network.
import { describe, expect, it } from 'vitest';
import { GoogleBooksClient } from '@hnet/goodreads';
import {
  capturedWork,
  hitsById,
  replayFetch,
  type CapturedHit,
  type CapturedWork,
} from '../../goodreads/__tests__/fixtures/google-books-replay';
import { listBookHitAcceptor, listBookIdentityMatches } from '../src/book-list-identity';

const want = (work: CapturedWork) => ({
  title: work.title,
  author: work.author,
  authors: work.authors,
});
const matches = (work: CapturedWork, hit: CapturedHit) =>
  listBookIdentityMatches(want(work), {
    ...hit,
    author: (hit.authors ?? []).join(', '),
    authors: hit.authors ?? [],
  });

/** The list's English lookup, as runListBookRequests asks it; `strict: false` is the lookup before OP1567. */
async function englishLookup(
  work: CapturedWork,
  options: Parameters<typeof replayFetch>[1] & { strict?: boolean } = {},
) {
  const { fetchImpl, calls } = replayFetch(work, options);
  const gb = new GoogleBooksClient({
    baseUrl: 'http://fixture.invalid/books/v1',
    apiKey: 'fixture',
    retries: 0,
    fetchImpl,
  });
  const volume = await gb.resolveVolume({
    title: work.title,
    author: work.author,
    language: 'en',
    confirmComic: true,
    ...(options.strict === false ? {} : { accept: listBookHitAcceptor(want(work)) }),
  });
  return { volume, calls };
}

describe('the list English lookup walks to the exact edition (OP1567)', () => {
  it.each([
    ['Dune', 'q_5WzQEACAAJ', '74t50gEACAAJ'],
    ['Where the Crawdads Sing', 'LGRlEAAAQBAJ', 'IxWOEAAAQBAJ'],
    ['The talisman', 'IWaArgEACAAJ', 'R0PrEAAAQBAJ'],
  ])('%s: takes the exact later hit, not the first edition %s', async (title, first, exact) => {
    const work = capturedWork(title);
    const { volume, calls } = await englishLookup(work);
    expect(volume).toMatchObject({ volumeId: exact, comicChecked: true, isComic: false });
    expect(matches(work, hitsById(work, [exact])[0]!)).toBe(true);
    // The hits skipped on the way cost no call: one search and the one confirm.
    expect(calls).toEqual([
      `search en intitle:${title}+inauthor:${work.author}`,
      `volume ${exact}`,
    ]);
    // Before OP1567 the same answer ended on the first edition, which the list check refuses.
    const before = await englishLookup(work, { strict: false });
    expect(before.volume?.volumeId).toBe(first);
    expect(matches(work, hitsById(work, [first])[0]!)).toBe(false);
  });

  it.each(['Sapiens', 'Mistborn', 'Becoming'])(
    '%s: still refused when only subtitled or other editions exist, with no /volumes call',
    async (title) => {
      const work = capturedWork(title);
      const { volume, calls } = await englishLookup(work);
      expect(volume).toBeNull();
      expect(calls).toEqual([
        `search en intitle:${title}+inauthor:${work.author}`,
        `search en ${title} ${work.author}`,
      ]);
    },
  );

  it('a foreign edition of the exact title is skipped even though its naming matches (Becoming)', async () => {
    const work = capturedWork('Becoming');
    const [indonesian] = hitsById(work, ['rMGoDwAAQBAJ']);
    expect(indonesian!.language).toBe('id');
    expect(matches(work, indonesian!)).toBe(true);
    expect((await englishLookup(work)).volume).toBeNull();
  });

  it('box set, other author, foreign and comic hits ranked ahead of the exact one are never chosen', async () => {
    // Real hits re-ranked so each kind comes first.
    const dune = capturedWork('Dune');
    const duneLookup = await englishLookup(dune, {
      english: hitsById(dune, [
        'T2qR0QEACAAJ', // 6-Book Boxed Set
        '-eAMEAAAQBAJ', // Collection: Books 1-3
        '5ihVAAAACAAJ', // another work, other credits
        'q_5WzQEACAAJ', // Movie Tie-In
        '74t50gEACAAJ', // Dune
      ]),
    });
    expect(duneLookup.volume?.volumeId).toBe('74t50gEACAAJ');
    expect(duneLookup.calls.filter((c) => c.startsWith('volume'))).toEqual(['volume 74t50gEACAAJ']);

    const crawdads = capturedWork('Where the Crawdads Sing');
    const crawdadsLookup = await englishLookup(crawdads, {
      english: hitsById(crawdads, [
        'NgOJzwEACAAJ', // other credits
        'XGwZEAAAQBAJ', // Spanish
        'LGRlEAAAQBAJ', // Reese's Book Club
        'RLmxDwAAQBAJ', // Deluxe Edition
        'IxWOEAAAQBAJ', // the book
      ]),
    });
    expect(crawdadsLookup.volume?.volumeId).toBe('IxWOEAAAQBAJ');

    const talisman = capturedWork('The talisman');
    const talismanLookup = await englishLookup(talisman, {
      english: hitsById(talisman, [
        'wC9_D-a441MC', // comic: The Talisman 1: The Road of Trials
        'JyzOAQAACAAJ', // comic: The Talisman: The road of trials
        'IWaArgEACAAJ', // another edition's naming
        'R0PrEAAAQBAJ', // The Talisman: A Novel
      ]),
    });
    expect(talismanLookup.volume).toMatchObject({ volumeId: 'R0PrEAAAQBAJ', isComic: false });
    expect(talismanLookup.calls.filter((c) => c.startsWith('volume'))).toEqual([
      'volume R0PrEAAAQBAJ',
    ]);
  });

  it('the other-volume, comic and box-set hits in real answers are never chosen (Sapiens, Mistborn)', async () => {
    const sapiens = capturedWork('Sapiens');
    // A graphic history volume and a two-book set, both in the captured answer.
    for (const id of ['c9Sp0AEACAAJ', '8E9B0QEACAAJ'])
      expect(matches(sapiens, hitsById(sapiens, [id])[0]!)).toBe(false);
    expect((await englishLookup(sapiens)).volume).toBeNull();
    const mistborn = capturedWork('Mistborn');
    // Book Two of Mistborn, and a later Mistborn book.
    for (const id of ['Y-41Q9zk32kC', 'zJNJNs1aggkC'])
      expect(matches(mistborn, hitsById(mistborn, [id])[0]!)).toBe(false);
    expect((await englishLookup(mistborn)).volume).toBeNull();
  });

  it('a comic of the wanted work still stops the walk: no later edition is tried', async () => {
    // The captured full records are not in the fixture; this one answers as a comic.
    const talisman = capturedWork('The talisman');
    const { volume, calls } = await englishLookup(talisman, {
      full: (hit) =>
        hit.id === 'R0PrEAAAQBAJ' ? { ...hit, categories: ['Comics & Graphic Novels'] } : hit,
    });
    expect(volume).toMatchObject({ volumeId: 'R0PrEAAAQBAJ', isComic: true, comicChecked: true });
    // -x2p0gEACAAJ, the same naming ranked next, is never confirmed or taken.
    expect(calls).toEqual([
      `search en intitle:${talisman.title}+inauthor:${talisman.author}`,
      'volume R0PrEAAAQBAJ',
    ]);
  });
});
