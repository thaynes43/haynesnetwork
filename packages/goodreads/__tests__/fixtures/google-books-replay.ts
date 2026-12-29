// OP1567 — replays the real Google Books answers in google-books-editions.json through an injected fetch, so the real
// client walks real hits. Shared by the goodreads and domain tests. No network.
import { readFileSync } from 'node:fs';

export interface CapturedHit {
  id: string;
  title: string;
  subtitle?: string;
  authors?: string[];
  language?: string;
  categories?: string[];
  publisher?: string;
}

export interface CapturedWork {
  title: string;
  author: string;
  authors: string[];
  /** The unrestricted title-and-author search. */
  plain: CapturedHit[];
  /** The same search with langRestrict=en. */
  english: CapturedHit[];
}

const works: readonly CapturedWork[] = (
  JSON.parse(readFileSync(new URL('./google-books-editions.json', import.meta.url), 'utf8')) as {
    works: CapturedWork[];
  }
).works;

export function capturedWork(title: string): CapturedWork {
  const work = works.find((w) => w.title === title);
  if (!work) throw new Error(`no captured answer for ${title}`);
  return work;
}

/** Pick captured hits by id, in the given order (a real answer re-ranked). */
export function hitsById(work: CapturedWork, ids: readonly string[]): CapturedHit[] {
  const all = [...work.plain, ...work.english];
  return ids.map((id) => {
    const hit = all.find((h) => h.id === id);
    if (!hit) throw new Error(`no captured hit ${id}`);
    return hit;
  });
}

const wrap = (hit: CapturedHit) => ({
  id: hit.id,
  volumeInfo: {
    title: hit.title,
    subtitle: hit.subtitle,
    authors: hit.authors,
    language: hit.language,
    categories: hit.categories,
    publisher: hit.publisher,
  },
});

/**
 * A fetch over one work's captured answers. A langRestrict=en search gets the English answer (the plain-words leg was
 * not captured; it gets the same answer unless `words` is given), any other title search the plain one, and
 * `/volumes/{id}` the hit itself (the full records were not captured). Anything else, an ISBN search included, fails.
 */
export function replayFetch(
  work: CapturedWork,
  options: {
    english?: CapturedHit[];
    words?: CapturedHit[];
    full?: (hit: CapturedHit) => CapturedHit;
  } = {},
) {
  const calls: string[] = [];
  const english = options.english ?? work.english;
  const words = options.words ?? english;
  const fetchImpl = async (input: string | URL | Request): Promise<Response> => {
    const url = new URL(String(input));
    const full = /\/volumes\/([^/]+)$/.exec(url.pathname);
    if (full) {
      const id = decodeURIComponent(full[1]!);
      calls.push(`volume ${id}`);
      const hit = [...work.plain, ...work.english, ...english, ...words].find((h) => h.id === id);
      if (!hit) throw new Error(`no captured hit ${id}`);
      return new Response(JSON.stringify(wrap(options.full ? options.full(hit) : hit)));
    }
    const q = url.searchParams.get('q') ?? '';
    const restricted = url.searchParams.get('langRestrict');
    calls.push(`search${restricted ? ` ${restricted}` : ''} ${q}`);
    if (q.startsWith('isbn:') || (restricted && restricted !== 'en'))
      throw new Error(`not captured: ${q}`);
    const answer = !restricted ? work.plain : q.startsWith('intitle:') ? english : words;
    return new Response(JSON.stringify({ items: answer.map(wrap) }));
  };
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls };
}
