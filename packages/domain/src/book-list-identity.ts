import {
  gbIsOmnibusVolume,
  gbQueryTitle,
  volumeNumbersAgree,
  type GbHitNaming,
} from '@hnet/goodreads';
import { pairingCreditsAgree, pairingTitleKey } from './pairing-work-identity';
import {
  llBookAuthorMismatch,
  llBookMismatch,
  llTitleText,
  llSeriesPositions,
  type LlBookNaming,
} from './ll-book-check';

export function listBookIsPackaged(book: LlBookNaming): boolean {
  return (
    /#\s*\d+\s*[-–]\s*\d+|\bbooks\s+\d+\s*[-–]\s*\d+/i.test(
      [book.title, book.subtitle].join(' '),
    ) || gbIsOmnibusVolume({ title: book.title ?? undefined, subtitle: book.subtitle ?? undefined })
  );
}

const decoration = (value: string): boolean =>
  /^(?:a\s+)?(?:novel|unabridged|abridged|(?:audio|kindle|illustrated|revised|special)\s+edition|edition)$/i.test(
    value.trim(),
  ) ||
  /^(?:book|bk|vol|volume|part)\s+(?:\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:of|in)\s+\S+/i.test(
    value.trim(),
  );

/** Only evidenced series/packaging annotations disappear; semantic subtitles remain load-bearing. */
function titleKey(title: string): string {
  let text = llTitleText(title).trim();
  const trailing = /\s*[([]([^()[\]]*)[)\]]\s*$/;
  for (let match = trailing.exec(text); match; match = trailing.exec(text)) {
    const annotation = match[1]!.trim();
    const series = llSeriesPositions(annotation).size > 0;
    text = text.slice(0, match.index) + (series || decoration(annotation) ? '' : `: ${annotation}`);
  }
  return pairingTitleKey(
    gbQueryTitle(text)
      .split(/\s*:\s*|\s+[-–—]\s+/)
      .filter((part) => !decoration(part))
      .join(': '),
  );
}

function credits(
  author: string | null | undefined,
  authors?: readonly string[],
): readonly string[] {
  if (authors) return authors;
  const parts = (author ?? '').split(/\s*,\s*/);
  return parts.length > 1 && parts.every((part) => part.trim().split(/\s+/).length >= 2)
    ? parts
    : author
      ? [author]
      : [];
}

/** Lenient legacy guards plus strict work-title and complete-credit agreement for native requests. */
export function listBookIdentityMatches(
  want: { title: string; author: string | null; authors?: readonly string[] },
  book: LlBookNaming & { authors?: readonly string[] },
): boolean {
  if (!book.title?.trim() || !book.author?.trim() || listBookIsPackaged(book)) return false;
  const found = [book.title, book.subtitle].filter(Boolean).join(': ');
  // A bare title can be the first book. Never discard a later volume number as decoration.
  const wantedNumbers = llSeriesPositions(want.title);
  const foundNumbers = llSeriesPositions(found);
  if (!wantedNumbers.size) wantedNumbers.add(1);
  if (!foundNumbers.size) foundNumbers.add(1);
  if (
    wantedNumbers.size !== foundNumbers.size ||
    [...wantedNumbers].some((n) => !foundNumbers.has(n))
  )
    return false;
  if (
    !volumeNumbersAgree(want.title, found) ||
    llBookMismatch(want, { ...book, title: llTitleText(book.title) }) ||
    llBookAuthorMismatch(want.author, book)
  )
    return false;
  const key = titleKey(want.title);
  return (
    Boolean(key && key === titleKey(found)) &&
    pairingCreditsAgree(
      { author: want.author, authors: credits(want.author, want.authors) },
      { author: book.author, authors: credits(book.author, book.authors) },
    )
  );
}

const COUNT_WORDS = 'one two three four five six seven eight nine ten eleven twelve'.split(' ');
const ORDINALS =
  'first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth'.split(' ');
const ROMAN = 'i ii iii iv v vi vii viii ix x xi xii'.split(' ');
const NUMBER = `\\d{1,3}|${COUNT_WORDS.join('|')}|${ROMAN.join('|')}`;
/** "Part 1", "Pt. One", "Vol II", "Tome 1": a split edition's own part. "Book 2" and "#2" are series positions. */
const PART_NUMBER = new RegExp(`\\b(?:part|pt|volume|vol|tome)\\b\\.?[\\s-]*(${NUMBER})\\b`, 'gi');
/** "Second Volume", "1st Part". */
const ORDINAL_PART = new RegExp(
  `\\b(${ORDINALS.join('|')}|\\d{1,2}(?:st|nd|rd|th))[\\s-]+(?:part|volume|tome)\\b`,
  'gi',
);
/** "1 of 2", "Two of Three", "1 of II", "1/2"; never "Book One of the Stormlight Archive". */
const PART_COUNT = new RegExp(
  `\\b(${NUMBER})[\\s-]+of[\\s-]+(${NUMBER})\\b|\\b(\\d{1,3})\\s*/\\s*(\\d{1,3})\\b`,
  'gi',
);

function numberOf(raw: string): number {
  const word = raw.toLowerCase();
  for (const names of [COUNT_WORDS, ORDINALS, ROMAN]) {
    const at = names.indexOf(word);
    if (at >= 0) return at + 1;
  }
  return parseInt(word, 10);
}

/** The split-edition markers a text names, part, volume and tome alike: `part:1`, `count:1/2`. */
function splitMarkers(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(PART_NUMBER)) out.add(`part:${numberOf(m[1]!)}`);
  for (const m of text.matchAll(ORDINAL_PART)) out.add(`part:${numberOf(m[1]!)}`);
  for (const m of text.matchAll(PART_COUNT))
    out.add(`count:${numberOf(m[1] ?? m[3]!)}/${numberOf(m[2] ?? m[4]!)}`);
  return out;
}

/**
 * OP1567: a Google Books English walk's `accept` over one search hit's naming. The identity check, and a split edition
 * ("Part 1", "Vol. II", "Second Volume", "Volume 1 of 2", "1/2") only when the wanted title names the same part or
 * count. Never used to re-check a book LazyLibrarian already holds.
 */
export function listBookHitAcceptor(want: {
  title: string;
  author: string | null;
  authors?: readonly string[];
}): (hit: GbHitNaming) => boolean {
  const wanted = splitMarkers(want.title);
  return (hit) =>
    [...splitMarkers([hit.title, hit.subtitle].filter(Boolean).join(': '))].every((marker) =>
      wanted.has(marker),
    ) && listBookIdentityMatches(want, { ...hit, author: hit.authors.join(', ') });
}
