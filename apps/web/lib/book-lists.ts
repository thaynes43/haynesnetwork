// ADR-127 / DESIGN-056 D-01, D-08 (PLAN-092 S3) — the pure half of the Book lists page: which search the two boxes ask
// for, and the plain links out. No network, no React.
import type { RouterInputs, RouterOutputs } from '@/lib/trpc-client';

export type BookSearchInput = RouterInputs['bookLists']['search'];
export type BookCandidateWire = RouterInputs['bookLists']['addItem']['book'];
export type BookFormat = NonNullable<RouterInputs['bookLists']['request']['format']>;
export type BookFormatState = Extract<
  RouterOutputs['bookLists']['search'],
  { outcome: 'ok' }
>['books'][number]['states']['ebook'];
export type BookLabel = NonNullable<BookFormatState['label']>;

export type BookRequestEntry = RouterOutputs['bookLists']['requests'][number];

export const FORMAT_NAME: Record<BookFormat, string> = { ebook: 'Ebook', audiobook: 'Audiobook' };

/**
 * My requests as this page reads them. During a rollout an older server answers one entry per format with no `formats`
 * (before ADR-128); such an entry counts as no entry, so nothing reads a slot that is not there.
 */
export function currentRequests(data: readonly unknown[] | null | undefined): BookRequestEntry[] {
  if (!Array.isArray(data)) return [];
  return data.filter((entry): entry is BookRequestEntry => {
    const formats = (entry as { formats?: unknown } | null)?.formats as
      Record<string, unknown> | null | undefined;
    return (
      typeof formats === 'object' &&
      formats !== null &&
      FORMAT_KEYS.every((format) => typeof formats[format] === 'object' && formats[format] !== null)
    );
  });
}
const FORMAT_KEYS = ['ebook', 'audiobook'] as const;
export const LABEL_TONE: Record<BookLabel, 'ok' | 'info' | 'muted'> = {
  'In your library': 'ok',
  Arriving: 'info',
  Downloading: 'info',
  'Looking for it': 'info',
  // Waiting, like a miss, until the next try (DESIGN-056 D-06).
  'Found, trying again': 'muted',
  'Not found yet': 'muted',
};

/**
 * What the page says about asking for a book, in one place (ADR-128: one Request book press looks for both formats,
 * and each shows its own progress). Plain words and no internal names.
 */
export const REQUEST_WORDS = {
  intro:
    'Find a book, save it to a list, and request it. Requests are picked up within about an hour.',
  both: 'Request book looks for both the ebook and the audiobook, and each shows its own progress. If one is already in your library, it looks for the other only.',
  savesFirst: 'Requesting a book also saves it to this list.',
  checking:
    'We check for books about once an hour. “Not found yet” means we’ll keep checking. “Found, trying again” means we found the book but couldn’t start the download, so we’ll try again later.',
  none: 'Find a book and request it. We look for both the ebook and the audiobook.',
  hub: 'Find a book, save it to a list, and request it. We look for the ebook and the audiobook.',
  button: 'Request book',
  busy: 'Requesting…',
  /** Before a press, when one format is already in the library or already asked for. */
  onlyOther: (have: BookFormat, held: boolean) => {
    const other = have === 'ebook' ? 'audiobook' : 'ebook';
    return held
      ? `Your library has the ${have}, so Request book looks for the ${other} only.`
      : `The ${have} is already requested, so Request book adds the ${other}.`;
  },
  /** After a press: the formats it asked for. */
  done: (formats: readonly BookFormat[]) =>
    formats.length === 0
      ? 'Requested.'
      : `Requested. We’ll look for the ${formats.length === 2 ? 'ebook and the audiobook' : formats[0]}.`,
  failed: 'That request didn’t go through. Try again.',
  notOnList: 'This book is no longer on your lists. Save it again to request it.',
  notEnglish: 'not in English',
  /** My requests, for a format with no row: a request from before ADR-128 until the hourly pass adds it (never beside
   *  a parked row). */
  notYet: 'not requested yet',
  requestedOn: (iso: string) =>
    `Requested ${new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`,
} as const;

const looksLikeIsbn = (value: string) =>
  /^(?:\d{9}[\dXx]|97[89]\d{10})$/.test(value.replace(/[\s-]/g, ''));

/**
 * One box for a title, an ISBN or any words, plus an optional author. An author makes it a title search; two characters
 * are too few for Open Library's word search, so a short title ("It") is searched as a title.
 */
export function bookSearchInput(words: string, author: string): BookSearchInput | null {
  const text = words.trim();
  const by = author.trim();
  if (!text) return by ? { mode: 'any', text: by } : null;
  if (looksLikeIsbn(text)) return { mode: 'isbn', isbn: text };
  if (by) return { mode: 'title', title: text, author: by };
  return [...text].length < 3 ? { mode: 'title', title: text } : { mode: 'any', text };
}

/** Public search pages, never an account, a cart or a loan (ADR-127 C-08). */
export function elsewhereLinks(book: { workKey: string; title: string; authors: string[] }) {
  const q = encodeURIComponent([book.title, book.authors[0]].filter(Boolean).join(' '));
  return [
    { name: 'Open Library', href: `https://openlibrary.org/works/${book.workKey}` },
    { name: 'WorldCat', href: `https://search.worldcat.org/search?q=${q}` },
    { name: 'OverDrive', href: `https://www.overdrive.com/search?q=${q}` },
    { name: 'Bookshop.org', href: `https://bookshop.org/search?keywords=${q}` },
  ];
}

/** "Alex Example, Blair Example and 3 more · 2001": a long credit list never fills the row. */
export function bookByline(authors: string[], year: number | null = null): string {
  const names =
    authors.length > 3
      ? `${authors.slice(0, 2).join(', ')} and ${authors.length - 2} more`
      : authors.join(', ');
  return [names || 'Author unknown', year].filter(Boolean).join(' · ');
}
