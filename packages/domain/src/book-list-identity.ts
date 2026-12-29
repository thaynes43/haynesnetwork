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
const COUNT = `\\d{1,3}|${COUNT_WORDS.join('|')}`;
/** "Volume 1 of 2", "Part Two of Three": a count of a split edition, never "Book One of the Stormlight Archive". */
const SPLIT_COUNT = new RegExp(`\\b(${COUNT})[\\s-]+of[\\s-]+(${COUNT})\\b`, 'gi');
const countOf = (raw: string): number => COUNT_WORDS.indexOf(raw.toLowerCase()) + 1 || Number(raw);

function splitCounts(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(SPLIT_COUNT)) out.add(`${countOf(m[1]!)}/${countOf(m[2]!)}`);
  return out;
}

/**
 * OP1567: a Google Books English walk's `accept` over one search hit's naming. The identity check, and a split edition
 * ("Volume 1 of 2", "Part 2 of 2") only when the wanted title names the same count. Never used to re-check a book
 * LazyLibrarian already holds.
 */
export function listBookHitAcceptor(want: {
  title: string;
  author: string | null;
  authors?: readonly string[];
}): (hit: GbHitNaming) => boolean {
  const wanted = splitCounts(want.title);
  return (hit) =>
    [...splitCounts([hit.title, hit.subtitle].filter(Boolean).join(': '))].every((count) =>
      wanted.has(count),
    ) && listBookIdentityMatches(want, { ...hit, author: hit.authors.join(', ') });
}
