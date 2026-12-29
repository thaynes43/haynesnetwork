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

/** A constructed work (the review's cases, not captured answers). */
const constructed = (
  title: string,
  author: string,
  english: CapturedHit[],
  authors = [author],
): CapturedWork => ({ title, author, authors, plain: [], english });
const hit = (id: string, title: string, rest: Partial<CapturedHit> = {}): CapturedHit => ({
  id,
  title,
  language: 'en',
  ...rest,
});

describe('a split edition is never this work (OP1567 review)', () => {
  it.each([
    ['The Stand', 'Stephen King', 'The Stand: Volume 1 of 2', undefined],
    ['The Stand', 'Stephen King', 'The Stand', 'Volume 1 of 2'],
    ['The Stand', 'Stephen King', 'The Stand', 'Part One of Two'],
    ['Shogun', 'James Clavell', 'Shogun (Part 1 of 2)', undefined],
    ['Les Misérables', 'Victor Hugo', 'Les Misérables: Volume 1 of 5', undefined],
    ['The Lord of the Rings', 'J.R.R. Tolkien', 'The Lord of the Rings: Volume 1 of 3', undefined],
    [
      'Words of Radiance (The Stormlight Archive, #2)',
      'Brandon Sanderson',
      'Words of Radiance: Part 2 of 2',
      undefined,
    ],
  ])('%s (%s) refuses "%s" %s', (title, author, hitTitle, subtitle) => {
    const work = constructed(title, author, []);
    const split = hit('split', hitTitle, { subtitle, authors: [author] });
    // The identity check alone takes it; it stays as it is for the books LazyLibrarian already holds.
    expect(matches(work, split)).toBe(true);
    expect(
      listBookHitAcceptor(want(work))({
        title: split.title,
        subtitle: split.subtitle ?? null,
        authors: [author],
        language: 'en',
      }),
    ).toBe(false);
  });

  it.each([
    ['The Way of Kings', 'Brandon Sanderson', 'Book One of the Stormlight Archive'],
    ['The Eye of the World', 'Robert Jordan', 'Book One of The Wheel of Time'],
  ])('%s still takes "%s" (a series name, not a count)', (title, author, subtitle) => {
    const accept = listBookHitAcceptor({ title, author, authors: [author] });
    expect(accept({ title, subtitle, authors: [author], language: 'en' })).toBe(true);
  });

  it('a wanted title that names the count takes only that count', () => {
    const accept = listBookHitAcceptor({
      title: 'The Stand: Volume 1 of 2',
      author: 'Stephen King',
    });
    const naming = (subtitle: string) => ({
      title: 'The Stand',
      subtitle,
      authors: ['Stephen King'],
      language: 'en',
    });
    expect(accept(naming('Volume 1 of 2'))).toBe(true);
    expect(accept(naming('Volume One of Two'))).toBe(true);
    expect(accept(naming('Volume 2 of 2'))).toBe(false);
  });

  it('the walk goes past a split edition to the whole book, and misses when only split ones exist', async () => {
    const stand = constructed('The Stand', 'Stephen King', [
      hit('stand-1-of-2', 'The Stand', {
        subtitle: 'Volume 1 of 2',
        authors: ['Stephen King'],
        categories: ['Fiction'],
      }),
      hit('stand', 'The Stand', { authors: ['Stephen King'], categories: ['Fiction'] }),
    ]);
    const whole = await englishLookup(stand);
    expect(whole.volume?.volumeId).toBe('stand');
    expect(whole.calls).toEqual([
      'search en intitle:The Stand+inauthor:Stephen King',
      'volume stand',
    ]);
    const radiance = constructed(
      'Words of Radiance (The Stormlight Archive, #2)',
      'Brandon Sanderson',
      [
        hit('radiance-2-of-2', 'Words of Radiance', {
          subtitle: 'Part 2 of 2',
          authors: ['Brandon Sanderson'],
        }),
      ],
    );
    expect((await englishLookup(radiance)).volume).toBeNull();
  });
});

describe('a skipped comic edition keeps the lookup closed (OP1567 review)', () => {
  const watchmen = constructed('Watchmen', 'Alan Moore', [
    hit('watchmen-deluxe', 'Watchmen (Deluxe Edition)', {
      authors: ['Alan Moore'],
      categories: ['Comics & Graphic Novels'],
    }),
    hit('watchmen-sparse', 'Watchmen', { authors: ['Alan Moore'] }),
  ]);
  const yearOne = constructed('Batman: Year One', 'Frank Miller', [
    hit('year-one-comic', 'Batman: Year One', {
      authors: ['Frank Miller', 'David Mazzucchelli'],
      categories: ['Comics & Graphic Novels'],
    }),
    hit('year-one-sparse', 'Batman: Year One', { authors: ['Frank Miller'] }),
  ]);

  it.each([
    ['Watchmen', watchmen, 'watchmen-sparse'],
    ['Batman: Year One', yearOne, 'year-one-sparse'],
  ])('%s: the sparse record after the skipped comic is not taken', async (_title, work, sparse) => {
    // The comic is skipped by the list check; the sparse record passes it.
    const [comic, record] = hitsById(work, [work.english[0]!.id, sparse]);
    expect(matches(work, comic!)).toBe(false);
    expect(matches(work, record!)).toBe(true);
    const { volume, calls } = await englishLookup(work);
    expect(volume).toBeNull();
    // Its confirm is the one call the lookup already made; nothing after it.
    expect(calls).toEqual([
      `search en intitle:${work.title}+inauthor:${work.author}`,
      `volume ${sparse}`,
    ]);
  });

  it('the evidence carries from the structured search to the plain-words search', async () => {
    const { volume, calls } = await englishLookup(watchmen, {
      english: hitsById(watchmen, ['watchmen-deluxe']),
      words: hitsById(watchmen, ['watchmen-sparse']),
    });
    expect(volume).toBeNull();
    expect(calls).toEqual([
      'search en intitle:Watchmen+inauthor:Alan Moore',
      'search en Watchmen Alan Moore',
      'volume watchmen-sparse',
    ]);
  });

  it('a later full record with categories, none a comic, is taken', async () => {
    const proven = await englishLookup(watchmen, {
      full: (h) => (h.id === 'watchmen-sparse' ? { ...h, categories: ['Fiction'] } : h),
    });
    expect(proven.volume).toMatchObject({ volumeId: 'watchmen-sparse', isComic: false });
    const comic = await englishLookup(watchmen, {
      full: (h) =>
        h.id === 'watchmen-sparse'
          ? { ...h, categories: ['Fiction', 'Comics & Graphic Novels / Superheroes'] }
          : h,
    });
    expect(comic.volume).toBeNull();
  });
});

describe('the six captured works give the same answer as at bae28645 (OP1567 review)', () => {
  it.each([
    ['Dune', '74t50gEACAAJ', 1],
    ['Where the Crawdads Sing', 'IxWOEAAAQBAJ', 1],
    ['The talisman', 'R0PrEAAAQBAJ', 1],
    ['Sapiens', null, 2],
    ['Mistborn', null, 2],
    ['Becoming', null, 2],
  ])('%s → %s', async (title, id, searches) => {
    const work = capturedWork(title);
    const { volume, calls } = await englishLookup(work);
    expect(volume?.volumeId ?? null).toBe(id);
    expect(calls.filter((c) => c.startsWith('search'))).toHaveLength(searches);
    expect(calls.filter((c) => c.startsWith('volume'))).toEqual(id ? [`volume ${id}`] : []);
  });
});
