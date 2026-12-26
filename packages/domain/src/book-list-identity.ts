import { gbIsOmnibusVolume, gbQueryTitle, volumeNumbersAgree } from '@hnet/goodreads';
import { pairingCreditsAgree, pairingTitleKey } from './pairing-work-identity';
import {
  llBookAuthorMismatch,
  llBookMismatch,
  llTitleText,
  type LlBookNaming,
} from './ll-book-check';

export function listBookIsPackaged(book: LlBookNaming): boolean {
  return (
    /#\s*\d+\s*[-–]\s*\d+|\bbooks\s+\d+\s*[-–]\s*\d+/i.test(
      [book.title, book.subtitle].join(' '),
    ) || gbIsOmnibusVolume({ title: book.title ?? undefined, subtitle: book.subtitle ?? undefined })
  );
}

const numberWords: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  first: 1,
  second: 2,
  third: 3,
  fourth: 4,
  fifth: 5,
  sixth: 6,
  seventh: 7,
  eighth: 8,
  ninth: 9,
  tenth: 10,
};
const numberPattern = new RegExp(
  `(?:\\b(?:book|bk|vol|volume|part|no|number)\\.?\\s*|#\\s*)(\\d{1,3}|${Object.keys(numberWords).join('|')})\\b`,
  'gi',
);
const numbers = (title: string) =>
  [...title.matchAll(numberPattern)].map((m) => numberWords[m[1]!.toLowerCase()] ?? Number(m[1]));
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
    const series = numbers(annotation).length > 0;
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
  const wantedNumbers = numbers(want.title),
    foundNumbers = numbers(found);
  if (
    wantedNumbers.length &&
    foundNumbers.length &&
    (wantedNumbers.some((n) => !foundNumbers.includes(n)) ||
      foundNumbers.some((n) => !wantedNumbers.includes(n)))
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
    credits(want.author, want.authors).some((ours) =>
      credits(book.author, book.authors).some((theirs) =>
        pairingCreditsAgree({ author: ours }, { author: theirs }),
      ),
    )
  );
}
