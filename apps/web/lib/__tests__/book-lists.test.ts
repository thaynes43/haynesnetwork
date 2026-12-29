import { describe, expect, it } from 'vitest';
import { REQUEST_WORDS, bookByline, bookSearchInput, elsewhereLinks } from '../book-lists';

describe('bookSearchInput', () => {
  it.each([
    ['', '', null],
    ['  ', ' ', null],
    ['paper moon', '', { mode: 'any', text: 'paper moon' }],
    [' paper moon ', ' Example ', { mode: 'title', title: 'paper moon', author: 'Example' }],
    ['', 'Alex Example', { mode: 'any', text: 'Alex Example' }],
    ['It', '', { mode: 'title', title: 'It' }],
    ['1984', '', { mode: 'any', text: '1984' }],
    ['978-0-306-40615-7', 'ignored', { mode: 'isbn', isbn: '978-0-306-40615-7' }],
    ['0-8044-2957-x', '', { mode: 'isbn', isbn: '0-8044-2957-x' }],
    ['1234567890123', '', { mode: 'any', text: '1234567890123' }],
  ])('%j by %j', (words, author, query) => {
    expect(bookSearchInput(words, author)).toEqual(query);
  });
});

describe('elsewhereLinks', () => {
  it('links to public search pages with the title and first author encoded', () => {
    const links = elsewhereLinks({ workKey: 'OL1W', title: 'A & B?', authors: ['C #1', 'D'] });
    expect(links.map((link) => link.name)).toEqual([
      'Open Library',
      'WorldCat',
      'OverDrive',
      'Bookshop.org',
    ]);
    expect(links[0]!.href).toBe('https://openlibrary.org/works/OL1W');
    for (const { href } of links.slice(1)) {
      expect(href).toContain('=A%20%26%20B%3F%20C%20%231');
      expect(new URL(href).protocol).toBe('https:');
    }
  });
});

describe('bookByline', () => {
  it('names up to three authors, then counts the rest', () => {
    expect(bookByline(['A', 'B', 'C'], 2001)).toBe('A, B, C · 2001');
    expect(bookByline(['A', 'B', 'C', 'D', 'E'])).toBe('A, B and 3 more');
    expect(bookByline([], null)).toBe('Author unknown');
  });
});

describe('REQUEST_WORDS (ADR-128)', () => {
  const every = () =>
    Object.values(REQUEST_WORDS).flatMap((words) =>
      typeof words === 'string'
        ? [words]
        : [
            ...(['ebook', 'audiobook'] as const).flatMap((format) => [
              String((words as (...args: unknown[]) => string)(format, true)),
              String((words as (...args: unknown[]) => string)(format, false)),
            ]),
            String((words as (...args: unknown[]) => string)([])),
          ],
    );
  it('says plainly that one press looks for both formats', () => {
    expect(REQUEST_WORDS.both).toContain('both the ebook and the audiobook');
    expect(REQUEST_WORDS.done(['ebook', 'audiobook'])).toBe(
      'Requested. We’ll look for the ebook and the audiobook.',
    );
    expect(REQUEST_WORDS.done(['audiobook'])).toBe('Requested. We’ll look for the audiobook.');
    expect(REQUEST_WORDS.onlyOther('ebook', true)).toBe(
      'Your library has the ebook, so Request book looks for the audiobook only.',
    );
    expect(REQUEST_WORDS.onlyOther('audiobook', false)).toBe(
      'The audiobook is already requested, so Request book adds the ebook.',
    );
  });
  it('uses no em dash and no internal names', () => {
    for (const words of every()) {
      expect(words).not.toMatch(/—|–/);
      expect(words).not.toMatch(/LazyLibrarian|pairing|work key|format pairing|origin|twin/i);
    }
  });
});
