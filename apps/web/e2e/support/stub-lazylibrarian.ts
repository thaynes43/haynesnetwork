// ADR-055 / DESIGN-028 (PLAN-044) — the hermetic LazyLibrarian stub: the query-string command API
// (`/api?cmd=…&id=…&apikey=…`) the confined LL client drives, plus a call RECORDER (`/_stub/calls` +
// `/_stub/reset`, the stub-arr idiom) so a spec can assert the both-format queueBook push + the manual
// searchBook. Canned per-book statuses: gb-rpo LANDS (Open), gb-tog is dead-end Missing (Ignored) — the
// Search-again target. NEVER models LL provider config (out of scope by design).
import { createServer, type Server } from 'node:http';
import { SAB_JOBS } from './stub-sabnzbd';

export const STUB_LAZYLIBRARIAN_API_KEY = 'stub-ll-key';

export interface LlRecordedCall {
  cmd: string;
  id: string | null;
  type: string | null;
}

export interface StubLazyLibrarianServer {
  baseUrl: string;
  stop: () => Promise<void>;
}

/**
 * The per-book status the stub reports (drives the reconcile → per-format request state). gb-tog is
 * `Ignored` — the remaining DEAD-END Missing (the Search-again target): raw `Skipped` now auto-requeues
 * via the sweep (DESIGN-028 amendment 2026-07-15), so a fixture that must STAY Missing pins Ignored.
 *
 * ADR-055 amendment (2026-09-22 — the push guard): an `Open` row in the REAL LL always carries the
 * matching `BookLibrary`/`AudioLibrary` import date, so the stub emits them too (the same
 * mirror-the-real-build discipline as the `getBook` 405 below). Without them a future e2e touching a
 * push path would silently bypass the guard instead of exercising it. The `Wanted` rows carry none —
 * they are genuinely missing, which is why the integrations spec still sees them queued.
 */
interface StubBookRow {
  BookID: string;
  Status: string;
  AudioStatus: string;
  BookLibrary?: string;
  AudioLibrary?: string;
  BookName?: string;
  AuthorName?: string;
  BookLang?: string;
}

/** DESIGN-056 D-09 — the Book lists fixture: unknown until `addBook` seats it Skipped, then each queue wants one format. */
const LIST_BOOK_ID = 'gb-paper-moon';

const STUB_IMPORTED_AT = '2026-07-11T23:38:10Z';

function bookStatus(id: string): StubBookRow {
  const held = { Status: 'Open', AudioStatus: 'Open', BookLibrary: STUB_IMPORTED_AT, AudioLibrary: STUB_IMPORTED_AT };
  if (id === 'gb-rpo') return { BookID: id, ...held }; // landed → covered
  if (id === 'gb-tog') return { BookID: id, Status: 'Ignored', AudioStatus: 'Ignored' }; // dead-end Missing
  // ADR-057 (PLAN-045) — the READ-shelf covered book: LL already holds it (landed → covered).
  if (id === 'gb-martian') return { BookID: id, ...held };
  return { BookID: id, Status: 'Wanted', AudioStatus: 'Wanted' };
}

/** Every book id the stub "knows" — the `getAllBooks` universe (comics never reach LL). */
const KNOWN_BOOK_IDS = ['gb-rpo', 'gb-tog', 'gb-martian', 'gb-hyp', 'gb-phm'];

// ADR-059 / DESIGN-030 D-11 — the Activity books fixtures, in the REAL LazyLibrarian shapes (verified against
// the live service 2026-09-29; the stub used to serve a grab-shaped `getWanted`, a shape the real service
// never returns — issue #615):
//   • `cmd=getWanted`  → one BOOK row per book whose ebook status is Wanted (`BookID`, `BookName`, `Status`,
//                        `AudioStatus`, `BookAdded`, ...) — feeds the `searching` stage.
//   • `cmd=getHistory` → the snatch log, one row per grab attempt (`BookID`, `NZBtitle`, `NZBdate`, `Status`
//                        Snatched/Failed/Processed/Seeding, `Source`, `DownloadID`, `AuxInfo`, `DLResult`,
//                        `Completed` epoch) — feeds every other stage.
// Together they span every in-flight stage + the incident: a searching book, a SAB-downloading row (paired to
// the SAB queue slot), the STRANDED import (Snatched + SAB-Completed but aged past the horizon — the OPS-013
// §11 42-book class), an LL post-process failure, and a dead usenet download (Snatched + SAB-Failed). The
// DownloadIDs join to the SAB stub's queue/history nzo_ids.
const AGED = '2020-01-01 00:00:00'; // well past the strand horizon → the SAB-Completed row reads as stranded

/** LL's `NZBdate` shape (`YYYY-MM-DD HH:MM:SS`), an hour ago — a Failed row must sit inside the 7-day window. */
function recentNzbDate(): string {
  return new Date(Date.now() - 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ');
}

function wantedRows(): Array<Record<string, string>> {
  return [
    {
      BookID: 'act-search',
      BookName: 'A Book Still Searching',
      Status: 'Wanted',
      AudioStatus: 'Skipped',
      BookAdded: '2026-07-12T00:00:00Z',
    },
  ];
}

function historyRows(): Array<Record<string, string | number | null>> {
  return [
    {
      BookID: 'act-dl',
      NZBtitle: 'A Book Downloading Now',
      NZBdate: AGED,
      Status: 'Snatched',
      Source: 'SABNZBD',
      DownloadID: SAB_JOBS.downloading,
      AuxInfo: 'eBook',
      NZBmode: 'nzb',
      DLResult: null,
      Completed: 0,
    },
    {
      BookID: 'act-strand',
      NZBtitle: 'The Stranded Import',
      NZBdate: AGED,
      Status: 'Snatched',
      Source: 'SABNZBD',
      DownloadID: SAB_JOBS.stranded,
      AuxInfo: 'eBook',
      NZBmode: 'nzb',
      DLResult: null,
      Completed: 0,
    },
    {
      BookID: 'act-ppfail',
      NZBtitle: 'A Book That Failed To Import',
      NZBdate: recentNzbDate(),
      Status: 'Failed',
      Source: null,
      DownloadID: null,
      AuxInfo: 'AudioBook',
      NZBmode: 'nzb',
      DLResult: 'Postprocessing failed — Progress: 0%',
      Completed: 0,
    },
    {
      BookID: 'act-dlfail',
      NZBtitle: 'A Dead Usenet Download',
      NZBdate: AGED,
      Status: 'Snatched',
      Source: 'SABNZBD',
      DownloadID: SAB_JOBS.dead,
      AuxInfo: 'eBook',
      NZBmode: 'nzb',
      DLResult: null,
      Completed: 0,
    },
  ];
}

export async function startStubLazyLibrarian(): Promise<StubLazyLibrarianServer> {
  const calls: LlRecordedCall[] = [];
  let listBook: StubBookRow | null = null;

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    const method = req.method ?? 'GET';

    if (path === '/_stub/calls' && method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ calls }));
      return;
    }
    if (path === '/_stub/reset' && method === 'POST') {
      calls.length = 0;
      listBook = null;
      res.writeHead(204);
      res.end();
      return;
    }

    if (path === '/api') {
      const cmd = url.searchParams.get('cmd') ?? '';
      const id = url.searchParams.get('id');
      const type = url.searchParams.get('type');
      if (cmd === 'addBook' || cmd === 'queueBook' || cmd === 'searchBook' || cmd === 'forceProcess') {
        calls.push({ cmd, id, type });
        if (id === LIST_BOOK_ID && cmd === 'addBook') {
          listBook = {
            BookID: id,
            BookName: 'The Paper Moon',
            AuthorName: 'Alex Example',
            BookLang: 'eng',
            Status: 'Skipped',
            AudioStatus: 'Skipped',
          };
        }
        if (id === LIST_BOOK_ID && cmd === 'queueBook' && listBook) {
          if (type === 'AudioBook') listBook.AudioStatus = 'Wanted';
          else listBook.Status = 'Wanted';
        }
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('OK');
        return;
      }
      if (cmd === 'getAllBooks') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify([...KNOWN_BOOK_IDS.map(bookStatus), ...(listBook ? [listBook] : [])]));
        return;
      }
      if (cmd === 'getBook') {
        // Mirror the REAL deployed LL build: it has no getBook command (found 2026-07-15) — any caller
        // that reaches for it must fail visibly here too, never get a comforting canned answer.
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ Success: false, Data: '', Error: { Code: 405, Message: 'Unknown command: getBook, try cmd=help' } }));
        return;
      }
      if (cmd === 'getWanted') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(wantedRows()));
        return;
      }
      if (cmd === 'getHistory') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(historyRows()));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('OK');
      return;
    }

    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ message: `stub-lazylibrarian: no handler for ${method} ${path}` }));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('stub-lazylibrarian: no port');
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    stop: () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}
