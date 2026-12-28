// ADR-127 / DESIGN-056 D-01, D-08 (PLAN-092 S3) — the pure half of the Book lists page: which search the two boxes ask
// for, and the plain links out. No network, no React.
import type { RouterInputs, RouterOutputs } from '@/lib/trpc-client';

export type BookSearchInput = RouterInputs['bookLists']['search'];
export type BookCandidateWire = RouterInputs['bookLists']['addItem']['book'];
export type BookFormat = RouterInputs['bookLists']['request']['format'];
export type BookFormatState = Extract<
  RouterOutputs['bookLists']['search'],
  { outcome: 'ok' }
>['books'][number]['states']['ebook'];
export type BookLabel = NonNullable<BookFormatState['label']>;

export const FORMAT_NAME: Record<BookFormat, string> = { ebook: 'Ebook', audiobook: 'Audiobook' };
export const LABEL_TONE: Record<BookLabel, 'ok' | 'info' | 'muted'> = {
  'In your library': 'ok',
  Arriving: 'info',
  Downloading: 'info',
  'Looking for it': 'info',
  'Not found yet': 'muted',
};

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
