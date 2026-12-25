import { OpenLibraryInputError } from './errors';

/** Validate the check digit before converting an ISBN-10 to the canonical ISBN-13. */
export function normalizeIsbn(value: string): string {
  const isbn = value.replace(/[\s-]/g, '').toUpperCase();
  if (/^\d{9}[\dX]$/.test(isbn)) {
    const sum = [...isbn].reduce((n, c, i) => n + (c === 'X' ? 10 : Number(c)) * (10 - i), 0);
    if (sum % 11 !== 0) throw new OpenLibraryInputError('Invalid ISBN check digit');
    const prefix = `978${isbn.slice(0, 9)}`;
    const weighted = [...prefix].reduce((n, c, i) => n + Number(c) * (i % 2 === 0 ? 1 : 3), 0);
    return `${prefix}${(10 - (weighted % 10)) % 10}`;
  }
  if (/^97[89]\d{10}$/.test(isbn)) {
    const sum = [...isbn].reduce((n, c, i) => n + Number(c) * (i % 2 === 0 ? 1 : 3), 0);
    if (sum % 10 === 0) return isbn;
  }
  throw new OpenLibraryInputError('Invalid ISBN');
}
