// A show whose episodes the real Fix engine can repair, for the one-press Fix's spec and for `pnpm dev:local` by hand
// (DESIGN-055 D-16 step 3). A process of its own, because Playwright's transform cannot load @hnet/domain:
//
//   DATABASE_URL=… STUB_ARR_URL=… SABNZBD_URL=… tsx e2e/support/one-press-show.ts
//
// It serves the domain tests' stand-in for Sonarr (packages/domain/__tests__/stub-sonarr.ts) as series 77 "Some Show", which
// the stub *arr forwards to while this runs (`POST /_stub/one-press`), and it is the worker as well: `POST /pass` runs the
// engine against the stack's database. Time in here is set forward with each pass, so a run is over in seconds. Nothing in
// it reaches a real service.
//
//   POST /pass      {"until"?: "downloading", "passes"?: 1, "finish"?: true}  advance the open runs
//   POST /download  {"left": 0.57}     how much of the download is still to come
//   POST /show      {"releases"?: "good" | "wrong" | "none", "spares"?: false, "down"?: false, "engine"?: true}
//   GET  /state     the runs, and what file each episode has
import { createServer } from 'node:http';
import { getPool } from '@hnet/db';
import {
  advanceEpisodeFixRuns,
  buildArrClientBundle,
  fixClientAddressesFromEnv,
  listEpisodeFixRuns,
  setEpisodeFixEngine,
  upsertMediaItemsBatch,
} from '@hnet/domain';
import { StubSonarr, type Content, type Release } from '../../../../packages/domain/__tests__/stub-sonarr';

const content = (what: string, size: number, runTime: string): Content => ({ what, size, runTime });
const TITLES = ['The First Story', 'The Second Story', 'The Third Story', 'The Fourth Story', 'The Fifth Story', 'The Sixth Story'];

async function main(): Promise<void> {
  const show = new StubSonarr({
    1: [
      ...TITLES.map((title, i) => ({ n: i + 1, title, content: content(`FILE${i + 1}`, 1_000_000 + (i + 1) * 100_000, `2${i + 1}:0${i + 1}`) })),
      { n: 7, title: 'The Seventh Story' },
      { n: 8, title: 'The Eighth Story' },
    ],
  });
  let ahead = 0;
  show.now = () => new Date(Date.now() + ahead);
  // The stack has no key for the second SABnzbd, so this is the first one's address alone.
  const [address] = fixClientAddressesFromEnv();
  if (!address) throw new Error('the stack names no SABnzbd');
  Object.assign(show.clients[0]!, address);

  let next = 0;
  /** `wrong`: the picture and the sound are the first episode's, so the check turns each copy away. */
  const offer = (kind: 'good' | 'wrong' | 'none') => {
    show.releases =
      kind === 'none'
        ? []
        : [1, 2, 3].map((): Release => {
            next += 1;
            const what = kind === 'good' ? content(`NEW${next}`, 2_000_000 + next, '25:00') : content('FILE1', 1_100_000, '21:01');
            return { guid: `g${next}`, title: `Some.Show.S01E0${episode}.1080p.WEB-DL-NEW${next}`, group: `NEW${next}`, content: what };
          });
  };
  let episode = 3;
  let releases: 'good' | 'wrong' | 'none' = 'good';
  offer(releases);

  await upsertMediaItemsBatch({
    arrKind: 'sonarr',
    items: [{ arrItemId: 77, tvdbId: 1, title: 'Some Show', sortTitle: 'some show', year: 2020, monitored: true, qualityProfileId: 1, qualityProfileName: 'Any', rootFolder: '/tv', onDiskFileCount: 6, expectedFileCount: 8, sizeOnDisk: 9_000_000 }],
  });
  await setEpisodeFixEngine({ on: true, actorId: null });

  const opts = { apiKey: 'test', retryDelayMs: 0, getRetries: 0, fetchImpl: show.fetch } as const;
  const arr = buildArrClientBundle({
    sonarr: { ...opts, baseUrl: 'http://sonarr' },
    radarr: { ...opts, baseUrl: 'http://radarr' },
    lidarr: { ...opts, baseUrl: 'http://lidarr' },
    bazarr: { ...opts, baseUrl: 'http://bazarr' },
  });
  const pass = async () => {
    // The oldest open run of a show is the one that is worked on.
    const open = (await listEpisodeFixRuns({ openOnly: true })).at(-1);
    if (open && open.leadEpisodeId % 100 !== episode) {
      episode = open.leadEpisodeId % 100;
      offer(releases);
    }
    const { failed } = await advanceEpisodeFixRuns({
      arr,
      downloadClients: [{ address, jobs: (signal) => show.client.jobs(signal), remove: (id) => show.client.remove(id) }],
      owner: 'one-press-show',
      maxSteps: 1,
      lookAgainMs: 2 ** 31 - 1,
      now: () => show.now(),
      sleep: async (ms) => {
        ahead += ms;
        show.work();
      },
    });
    if (failed.length > 0) throw new Error(JSON.stringify(failed));
    ahead += 2 * 60_000;
    show.work();
    show.round();
  };
  const state = async () => ({
    runs: (await listEpisodeFixRuns({ limit: 20 })).map((run) => ({ id: run.id, episode: run.leadEpisodeId, state: run.state, ended: run.finishedAt !== null, ticketId: run.ticketId })),
    files: Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((n) => [`E0${n}`, show.holds(100 + n)])),
    sent: show.sent.map((x) => x.what),
  });

  const server = createServer((req, res) => {
    void (async () => {
      const answer = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      try {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        const raw = Buffer.concat(chunks).toString();
        const url = new URL(req.url ?? '/', 'http://localhost');
        if (url.pathname.startsWith('/api/')) {
          const r = await show.fetch(url, { method: req.method, ...(raw ? { body: raw } : {}) });
          res.writeHead(r.status, { 'content-type': r.headers.get('content-type') ?? 'application/json' });
          return res.end(await r.text());
        }
        const body = (raw ? JSON.parse(raw) : {}) as { until?: string; passes?: number; finish?: boolean; left?: number; releases?: typeof releases; spares?: boolean; down?: boolean; engine?: boolean; redownload?: boolean };
        if (url.pathname === '/pass') {
          for (let i = 0; i < (body.until ? 200 : (body.passes ?? 1)); i += 1) {
            const now = (await listEpisodeFixRuns({ openOnly: true })).at(-1);
            if (body.until && (body.until === 'end' ? !now : now?.state === body.until)) break;
            if (body.finish !== false && body.until !== 'downloading') show.finish();
            await pass();
          }
        } else if (url.pathname === '/download') {
          for (const j of show.jobs) if (j.state !== 'done') j.sizeLeft = Math.round(j.file.content.size * (body.left ?? 0.5));
        } else if (url.pathname === '/show') {
          if (body.releases) offer((releases = body.releases));
          // With a file on every episode there is nowhere to check a new copy.
          if (body.spares === false) for (const n of [7, 8]) if (show.holds(100 + n) === null) show.put([100 + n], content(`FILE${n}`, 1_000_000 + n * 100_000, `2${n}:0${n}`));
          if (body.down !== undefined) show.down = body.down;
          if (body.redownload !== undefined) show.redownloadFailed = body.redownload;
          if (body.engine !== undefined) await setEpisodeFixEngine({ on: body.engine, actorId: null });
        } else if (url.pathname !== '/state') return answer(404, { message: 'not here' });
        answer(200, await state());
      } catch (err) {
        answer(500, { message: String(err), stack: (err as Error).stack });
      }
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const at = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const forward = (to: string | null) =>
    fetch(`${process.env.STUB_ARR_URL}/_stub/one-press`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to }) });
  if (!(await forward(at)).ok) throw new Error('the stub *arr did not take the show');
  const stop = async () => {
    await forward(null).catch(() => undefined);
    server.close();
    await getPool().end();
    process.exit(0);
  };
  process.on('SIGTERM', () => void stop());
  process.on('SIGINT', () => void stop());
  // Read by the spec.
  console.log(`one-press-show ${at}`);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
