// Reusable stack harness — boots the full local environment as a plain async
// module (NO Playwright imports): embedded Postgres 16 (@hnet/test-utils), the
// real @hnet/db migrations (incl. the 0002 catalog seed), the stub OIDC provider,
// and the app server: `next dev`, or one production `next build` served by `next start`
// (ADR-103, StackOptions.server). The Playwright globalSetup is one consumer (production
// build by default); `pnpm dev:local` (apps/web/dev/local.ts) is the other (`next dev`,
// interactive browser, sign in as the stub personas — see stub-oidc.ts STUB_USERS).
//
// Entry point: `startStack(options?)` → `RunningStack` with an idempotent
// `stop()` that tears everything down in reverse (dev server → stub OIDC → PG).
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
// The /postgres subpath keeps CJS TS loaders (Playwright's transform) away from
// @hnet/test-utils' index → @hnet/db/migrate chain (`import.meta` there is
// invalid under the CJS transform); migrations run as a subprocess instead.
import { startPostgres, type StartedPostgres } from '@hnet/test-utils/postgres';
import { startStubOidc, type StubOidcServer } from './stub-oidc';
import { startStubArr, arrActivityQueueFixture, type StubArrServer } from './stub-arr';
import { startStubBazarr, type StubBazarrServer } from './stub-bazarr';
import { startStubPlex, type StubPlexServer } from './stub-plex';
import { startStubTautulli, type StubTautulliServer } from './stub-tautulli';
import { startStubMaintainerr, type StubMaintainerrServer } from './stub-maintainerr';
import { startStubPrometheus, type StubPrometheusServer } from './stub-prometheus';
import { startStubGatus, type StubGatusServer } from './stub-gatus';
import { startStubOpenWebUi, type StubOpenWebUiServer } from './stub-openwebui';
import { startStubAuthentik, type StubAuthentikServer } from './stub-authentik';
import { startStubBooks, type StubBooksServer } from './stub-books';
import { startStubGoodreads, type StubGoodreadsServer } from './stub-goodreads';
import { startStubOpenLibrary, type StubOpenLibraryServer } from './stub-openlibrary';
import { startStubLazyLibrarian, type StubLazyLibrarianServer } from './stub-lazylibrarian';
import { startStubSabnzbd, type StubSabnzbdServer } from './stub-sabnzbd';
import { startStubKapowarr, type StubKapowarrServer } from './stub-kapowarr';
import { startStubLibretto, type StubLibrettoServer } from './stub-libretto';
import { startStubSmtp, type StubSmtpServer } from './stub-smtp';
import { composeRuntimeEnv, DEFAULT_APP_PORT, type RuntimeEnv } from './env';
import { createStackTimings, teeChildOutput } from './timings';

const DEV_READY_TIMEOUT_MS = 180_000;

export interface StackOptions {
  /** App port (default 3100 — off 3000 so a local `pnpm dev` keeps its port). */
  port?: number;
  /**
   * Request every user-facing route once after boot (default true). Next's
   * dev server compiles on first request — on a cold CI runner that first-hit
   * cost can eat a per-test timeout (donor lesson, todos-for-dues). Under
   * `next start` it only loads the built route modules, well under a second.
   */
  prewarm?: boolean;
  /** Working directory containing the Next app (default process.cwd()). */
  cwd?: string;
  /**
   * ADR-103 — which Next server the stack runs (default `dev`; the Playwright globalSetup passes `start` unless
   * HNET_E2E_SERVER=dev). `dev` is `next dev` (on-demand compile, hot reload). `start` runs one production
   * `next build` (overlapped with the Postgres + seed boot, no TypeScript pass) and serves it with `next start`.
   * Both set the harness flag HNET_E2E_HARNESS=1 (with BETTER_AUTH_URL on localhost, which the guard requires),
   * which keeps a production build on the suite's non-production behaviour where the app branches on NODE_ENV: the
   * two /e2e harness routes render, the ADR-081 boot tasks stay off, Better Auth does not rate limit, and Trash
   * candidates refresh inline (`@hnet/domain/e2e-harness`).
   */
  server?: 'dev' | 'start';
}

export interface RunningStack {
  appUrl: string;
  pg: StartedPostgres;
  oidc: StubOidcServer;
  /** Stub Sonarr/Radarr/Lidarr/Seerr stand-in (DESIGN-005 e2e layer). */
  arr: StubArrServer;
  /** Stub Bazarr stand-in — subtitle-fix e2e layer (ADR-016 / D-19). */
  bazarr: StubBazarrServer;
  /** Stub Plex stand-in — library self-service e2e layer (ADR-017 / DESIGN-007). */
  plex: StubPlexServer;
  /** Stub Tautulli ×3 (one server, keyed per instance) — watch history (ADR-088 / PLAN-068 S3). */
  tautulli: StubTautulliServer;
  /** Stub Maintainerr stand-in — Trash section e2e layer (ADR-023 / DESIGN-010). */
  maintainerr: StubMaintainerrServer;
  /** Stub Prometheus stand-in — free-space-trend e2e layer (ADR-030 amendment 2026-07-09). */
  prometheus: StubPrometheusServer;
  /** Stub Gatus stand-in — front-page uptime badge e2e layer (ADR-079 / DESIGN-004 D-25). */
  gatus: StubGatusServer;
  /** Stub Open WebUI stand-in — AI-usage sub-tab e2e layer (ADR-044 / DESIGN-022). */
  openWebUi: StubOpenWebUiServer;
  authentik: StubAuthentikServer;
  /** Stub Kavita + Audiobookshelf stand-in — Books Library e2e layer (ADR-046 / DESIGN-024). */
  books: StubBooksServer;
  /** Stub Goodreads (RSS + vanity redirect + Google Books) — Integrations e2e layer (ADR-055 / DESIGN-028). */
  goodreads: StubGoodreadsServer;
  openlibrary: StubOpenLibraryServer;
  /** Stub LazyLibrarian (command API + call recorder) — Integrations e2e layer (ADR-055 / DESIGN-028). */
  lazylibrarian: StubLazyLibrarianServer;
  /** Stub SABnzbd (queue/history + recorder) — the Activity books adapter's usenet leg (ADR-059 / PLAN-048). */
  sabnzbd: StubSabnzbdServer;
  /** Stub Kapowarr (REST + call recorder) — comic routing e2e layer (ADR-056 / PLAN-046). */
  kapowarr: StubKapowarrServer;
  /** Stub Libretto (REST + call recorder) — collection manager e2e layer (ADR-070 / DESIGN-043). */
  libretto: StubLibrettoServer;
  smtp: StubSmtpServer;
  devServer: ChildProcess;
  /** The DESIGN-002 D-08 env the dev server was booted with. */
  env: RuntimeEnv;
  /** Idempotent, reverse-order teardown: dev server → … → stub Maintainerr → stub Tautulli → stub Plex → stub Bazarr → stub *arr → stub OIDC → Postgres. */
  stop: () => Promise<void>;
}

async function waitForReady(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastErr: unknown;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { redirect: 'manual' });
      // Any HTTP response means the server is up and accepting connections.
      if (res.status < 600) return;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Timed out (${timeoutMs}ms) waiting for ${url}; last error: ${String(lastErr)}`);
}

/**
 * Compile every user-facing route once. Dynamic routes are warmed with a
 * zero-UUID placeholder: the route MODULE compiles regardless of param value.
 */
async function prewarmRoutes(baseUrl: string): Promise<void> {
  const placeholderId = '00000000-0000-0000-0000-000000000000';
  const routes = [
    '/',
    '/login',
    // PLAN-047 / ADR-058 — the card-gallery drift gate (a harness route; ADR-103 keeps it in the suite's
    // production build): under `next dev`, compile it here so the first gallery assertion never pays the
    // cold compile inside its test budget.
    '/e2e/card-gallery',
    '/library',
    `/library/${placeholderId}`,
    '/library/plex',
    '/ledger',
    '/trash',
    // ADR-091 / DESIGN-050 (PLAN-069) — the connector pages the connections spec walks.
    '/settings/connections',
    '/oauth/consent',
    '/integrations',
    '/integrations/book-lists',
    '/my-fixes',
    '/admin',
    '/admin/catalog',
    '/admin/roles',
    '/admin/tags',
    '/admin/fixes',
    '/admin/restore',
    `/admin/users/${placeholderId}`,
    '/api/auth/get-session',
    '/api/trpc/profile.me',
  ];
  const start = Date.now();
  await Promise.all(
    routes.map((path) => fetch(baseUrl + path, { redirect: 'manual' }).catch(() => undefined)),
  );
  console.log(`[stack] prewarm: ${routes.length} routes compiled in ${Date.now() - start}ms`);
}

/**
 * Run a short-lived command to completion via ASYNC spawn, keeping THIS process's event loop alive
 * (unlike spawnSync). Needed when the child must reach a stub server hosted in this process. Rejects on a
 * nonzero exit or spawn error.
 */
async function runToCompletion(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
  label: string,
  onSpawn?: (child: ChildProcess) => void,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { env, cwd, stdio: 'inherit' });
    onSpawn?.(child);
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`e2e ${label} failed (exit ${String(code)})`));
    });
  });
}

/**
 * PLAN-068 S8 — run one tsx script against a RUNNING stack (its env, its stubs — hosted in this process, hence
 * the async spawn), e.g. `pnpm dev:local`'s watch-history bootstrap: the demo seed, then `--mode=watch`.
 */
export async function runInStack(
  stack: RunningStack,
  args: string[],
  label: string,
  cwd = process.cwd(),
): Promise<void> {
  await runToCompletion(
    join(cwd, 'node_modules', '.bin', 'tsx'),
    args,
    { ...process.env, ...stack.env },
    cwd,
    label,
  );
}

async function killDevServer(dev: ChildProcess): Promise<void> {
  if (dev.exitCode !== null || dev.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    dev.once('exit', () => resolve());
    try {
      dev.kill('SIGTERM');
    } catch {
      resolve();
      return;
    }
    const escalate = setTimeout(() => {
      try {
        dev.kill('SIGKILL');
      } catch {
        // already gone
      }
    }, 5_000);
    escalate.unref();
  });
}

/**
 * Boot the whole stack: embedded PG16 → migrations (subprocess — see the
 * @hnet/test-utils/postgres import note) → stub OIDC on a free port →
 * the app server (`next dev`, or the production build's `next start`) with the
 * composed env. Cleans up everything it managed to start if a later step fails.
 */
export async function startStack(options: StackOptions = {}): Promise<RunningStack> {
  const port = options.port ?? DEFAULT_APP_PORT;
  const cwd = options.cwd ?? process.cwd();
  const appUrl = `http://localhost:${port}`;
  const server = options.server ?? 'dev';
  const nextBin = join(cwd, 'node_modules', '.bin', 'next');
  const timings = createStackTimings();

  // `start`: kick the production build off FIRST so it overlaps Postgres, the migrations and the sync seeds
  // (none of which need the app). It builds without the stack's runtime env, like the release image does, except
  // for the harness flag and its localhost BETTER_AUTH_URL: the /e2e harness pages are static and prerender at
  // build time. HNET_E2E_BUILD=1 skips the build's TypeScript pass (next.config.ts).
  let build: ChildProcess | undefined;
  let buildDone: Promise<void> | undefined;
  if (server === 'start') {
    buildDone = runToCompletion(
      nextBin,
      ['build'],
      {
        ...process.env,
        HNET_E2E_HARNESS: '1',
        BETTER_AUTH_URL: appUrl,
        HNET_E2E_BUILD: '1',
        NEXT_TELEMETRY_DISABLED: '1',
      },
      cwd,
      'next build',
      (child) => {
        build = child;
      },
    ).then(() => timings.mark('next-build-done'));
    // Observed below (await buildDone) or abandoned by a failed boot; never an unhandled rejection.
    buildDone.catch(() => undefined);
  }

  const pg = await startPostgres().catch((err: unknown) => {
    build?.kill('SIGKILL');
    throw err;
  });
  timings.mark('postgres');
  let oidc: StubOidcServer | undefined;
  let arr: StubArrServer | undefined;
  let bazarr: StubBazarrServer | undefined;
  let plex: StubPlexServer | undefined;
  let tautulli: StubTautulliServer | undefined;
  let maintainerr: StubMaintainerrServer | undefined;
  let prometheus: StubPrometheusServer | undefined;
  let gatus: StubGatusServer | undefined;
  let openWebUi: StubOpenWebUiServer | undefined;
  let authentik: StubAuthentikServer | undefined;
  let books: StubBooksServer | undefined;
  let goodreads: StubGoodreadsServer | undefined;
  let openlibrary: StubOpenLibraryServer | undefined;
  let lazylibrarian: StubLazyLibrarianServer | undefined;
  let sabnzbd: StubSabnzbdServer | undefined;
  let kapowarr: StubKapowarrServer | undefined;
  let libretto: StubLibrettoServer | undefined;
  let smtp: StubSmtpServer | undefined;
  let dev: ChildProcess | undefined;
  try {
    const migrate = spawnSync('pnpm', ['--filter', '@hnet/db', 'migrate'], {
      env: { ...process.env, DATABASE_URL: pg.connectionString },
      stdio: 'inherit',
    });
    if (migrate.status !== 0) {
      throw new Error(`@hnet/db migrations failed (exit ${String(migrate.status)})`);
    }

    // Seed the ledger rows the /library specs browse — a tsx subprocess for the
    // same CJS-transform reason migrations are (see the import note above).
    const seed = spawnSync(
      join(cwd, 'node_modules', '.bin', 'tsx'),
      [join(cwd, 'e2e', 'support', 'seed-ledger.ts')],
      {
        env: { ...process.env, DATABASE_URL: pg.connectionString },
        stdio: 'inherit',
        cwd,
      },
    );
    if (seed.status !== 0) {
      throw new Error(`e2e ledger seed failed (exit ${String(seed.status)})`);
    }
    timings.mark('migrations-and-ledger-seed');

    oidc = await startStubOidc();
    arr = await startStubArr();
    bazarr = await startStubBazarr();
    plex = await startStubPlex();
    tautulli = await startStubTautulli();
    maintainerr = await startStubMaintainerr();
    prometheus = await startStubPrometheus();
    gatus = await startStubGatus();
    openWebUi = await startStubOpenWebUi();
    authentik = await startStubAuthentik();
    books = await startStubBooks();
    goodreads = await startStubGoodreads();
    openlibrary = await startStubOpenLibrary();
    lazylibrarian = await startStubLazyLibrarian();
    sabnzbd = await startStubSabnzbd();
    kapowarr = await startStubKapowarr();
    libretto = await startStubLibretto();
    smtp = await startStubSmtp();
    timings.mark('stubs');
    const env = composeRuntimeEnv({
      databaseUrl: pg.connectionString,
      stubOidcBaseUrl: oidc.baseUrl,
      stubOidcDiscoveryUrl: oidc.discoveryUrl,
      stubArrBaseUrl: arr.baseUrl,
      stubBazarrBaseUrl: bazarr.baseUrl,
      stubPlexBaseUrl: plex.baseUrl,
      stubTautulliBaseUrl: tautulli.baseUrl,
      stubMaintainerrBaseUrl: maintainerr.baseUrl,
      stubPrometheusBaseUrl: prometheus.baseUrl,
      stubGatusBaseUrl: gatus.baseUrl,
      stubOpenWebUiBaseUrl: openWebUi.baseUrl,
      stubAuthentikBaseUrl: authentik.baseUrl,
      stubBooksBaseUrl: books.baseUrl,
      stubGoodreadsBaseUrl: goodreads.baseUrl,
      stubOpenLibraryBaseUrl: openlibrary.baseUrl,
      stubLazyLibrarianBaseUrl: lazylibrarian.baseUrl,
      stubSabnzbdBaseUrl: sabnzbd.baseUrl,
      stubKapowarrBaseUrl: kapowarr.baseUrl,
      stubLibrettoBaseUrl: libretto.baseUrl,
      stubSmtpPort: smtp.port,
      stubSmtpRecorderUrl: smtp.recorderUrl,
      appUrl,
    });

    // ADR-044 / DESIGN-022 — seed the ai_usage_chats mirror by RUNNING the real ai-usage-sync mode
    // against the stub OWUI (the strongest proof — it exercises the client → normalizer → single-writer
    // path production runs). Uses ASYNC spawn (not spawnSync): the stub OWUI is hosted in THIS process, so
    // the parent event loop must stay alive to answer the child's HTTP poll (spawnSync would deadlock it).
    await runToCompletion(
      join(cwd, 'node_modules', '.bin', 'tsx'),
      [join(cwd, '..', '..', 'packages', 'sync', 'src', 'scripts', 'sync.ts'), '--mode=ai-usage-sync'],
      { ...process.env, ...env },
      cwd,
      'ai-usage-sync seed',
    );

    // ADR-093 / DESIGN-052 D-20 — record a verified Watchlist Registry run by RUNNING the real watchlist-registry mode
    // against the stub plex.tv / community / Seerr (roster → owner list → community + Seerr per account), so the
    // Registry Gate verifies and Expedite / Expire now can delete. Specs that delete re-run it (it is fresh for 30
    // minutes, the gate's bound).
    await runToCompletion(
      join(cwd, 'node_modules', '.bin', 'tsx'),
      [join(cwd, '..', '..', 'packages', 'sync', 'src', 'scripts', 'sync.ts'), '--mode=watchlist-registry'],
      { ...process.env, ...env },
      cwd,
      'watchlist-registry seed',
    );

    // ADR-045 / DESIGN-023 — seed the authentik_users mirror by RUNNING the real authentik-users sync
    // against the stub Authentik (exercises client → normalizer → single-writer, exactly like prod), so
    // /admin/users renders the directory on first load without needing the Refresh button.
    await runToCompletion(
      join(cwd, 'node_modules', '.bin', 'tsx'),
      [join(cwd, '..', '..', 'packages', 'sync', 'src', 'scripts', 'sync.ts'), '--mode=authentik-users'],
      { ...process.env, ...env },
      cwd,
      'authentik-users seed',
    );

    // ADR-046 / DESIGN-024 — seed the books_items ledger by RUNNING the real books-sync mode against the
    // stub Kavita + Audiobookshelf (exercises client → normalizer → syncBooks single-writer, like prod), so
    // the Library Books/Audiobooks/Comics walls render content on first load.
    await runToCompletion(
      join(cwd, 'node_modules', '.bin', 'tsx'),
      [join(cwd, '..', '..', 'packages', 'sync', 'src', 'scripts', 'sync.ts'), '--mode=books-sync'],
      { ...process.env, ...env },
      cwd,
      'books-sync seed',
    );

    // ADR-066 / DESIGN-038 (PLAN-051) — mirror the stub Kavita/ABS COLLECTIONS by RUNNING the real
    // books-collections-sync mode (client -> fetcher -> syncBooksCollections single-writer, like
    // prod). AFTER books-sync (member refs resolve against the fresh books_items mirror), so the
    // book walls' Collections view + the ordered "List order" drill render on first load.
    await runToCompletion(
      join(cwd, 'node_modules', '.bin', 'tsx'),
      [
        join(cwd, '..', '..', 'packages', 'sync', 'src', 'scripts', 'sync.ts'),
        '--mode=books-collections-sync',
      ],
      { ...process.env, ...env },
      cwd,
      'books-collections-sync seed',
    );

    // ADR-059 / DESIGN-030 (PLAN-048) — populate the activity_import_failures ledger (no outbox row since
    // ADR-090) by RUNNING the real activity-scan mode against the stub LL + SAB AND the stub *arr (the adapter →
    // normalizer → evaluateActivityFailures single-writer, like prod), so the Activity failure detail pages
    // resolve + the failed tiles link on first load. The tab/badges themselves read LIVE (no seed needed).
    // Stage the *arr queue (the import_blocked movie) so the scan writes its durable failure row, then CLEAR
    // it (the ledger row persists in PG) so other specs start with an empty queue; the activity spec
    // re-stages the live queue itself for the mixed-list view (DESIGN-030 D-08).
    await fetch(`${arr.baseUrl}/_stub/queue`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ records: arrActivityQueueFixture() }),
    });
    await runToCompletion(
      join(cwd, 'node_modules', '.bin', 'tsx'),
      [join(cwd, '..', '..', 'packages', 'sync', 'src', 'scripts', 'sync.ts'), '--mode=activity-scan'],
      { ...process.env, ...env },
      cwd,
      'activity-scan seed',
    );
    await fetch(`${arr.baseUrl}/_stub/reset`, { method: 'POST' });
    timings.mark('sync-seeds');

    if (buildDone) {
      await buildDone;
      timings.mark('next-build-awaited');
    }

    // Spawn .bin/next directly — some pnpm versions filter child env vars.
    dev = spawn(nextBin, [server, '--port', String(port)], {
      env: { ...process.env, ...env, HNET_E2E_HARNESS: '1' },
      cwd,
      stdio: timings.serverLog ? ['ignore', 'pipe', 'pipe'] : 'inherit',
      detached: false,
    });
    if (timings.serverLog) teeChildOutput(dev, timings.serverLog, `next ${server}`);
    dev.on('exit', (code, signal) => {
      // 143 = 128 + SIGTERM: `next start` exits that way on the teardown's SIGTERM (`next dev` exits 0).
      if (code !== 0 && code !== null && code !== 143) {
        console.error(
          `[stack] dev server exited unexpectedly (code=${code}, signal=${signal ?? 'none'})`,
        );
      }
    });

    await waitForReady(appUrl, DEV_READY_TIMEOUT_MS);
    timings.mark('server-ready');
    if (options.prewarm !== false) await prewarmRoutes(appUrl);
    timings.mark('prewarm');
    timings.flush({ server });

    const running = dev;
    const runningArr = arr;
    const runningBazarr = bazarr;
    const runningPlex = plex;
    const runningTautulli = tautulli;
    const runningMaintainerr = maintainerr;
    const runningPrometheus = prometheus;
    const runningGatus = gatus;
    const runningOpenWebUi = openWebUi;
    const runningAuthentik = authentik;
    const runningBooks = books;
    const runningGoodreads = goodreads;
    const runningOpenLibrary = openlibrary;
    const runningLazyLibrarian = lazylibrarian;
    const runningSabnzbd = sabnzbd;
    const runningKapowarr = kapowarr;
    const runningLibretto = libretto;
    const runningSmtp = smtp;
    let stopped = false;
    return {
      appUrl,
      pg,
      oidc,
      arr: runningArr,
      bazarr: runningBazarr,
      plex: runningPlex,
      tautulli: runningTautulli,
      maintainerr: runningMaintainerr,
      prometheus: runningPrometheus,
      gatus: runningGatus,
      openWebUi: runningOpenWebUi,
      authentik: runningAuthentik,
      books: runningBooks,
      goodreads: runningGoodreads,
      openlibrary: runningOpenLibrary,
      lazylibrarian: runningLazyLibrarian,
      sabnzbd: runningSabnzbd,
      kapowarr: runningKapowarr,
      libretto: runningLibretto,
      smtp: runningSmtp,
      devServer: running,
      env,
      stop: async () => {
        if (stopped) return;
        stopped = true;
        await killDevServer(running);
        timings.serverLog?.end();
        await runningSmtp.stop().catch(() => undefined);
        await runningLibretto.stop().catch(() => undefined);
        await runningKapowarr.stop().catch(() => undefined);
        await runningSabnzbd.stop().catch(() => undefined);
        await runningLazyLibrarian.stop().catch(() => undefined);
        await runningOpenLibrary.stop().catch(() => undefined);
        await runningGoodreads.stop().catch(() => undefined);
        await runningBooks.stop().catch(() => undefined);
        await runningAuthentik.stop().catch(() => undefined);
        await runningOpenWebUi.stop().catch(() => undefined);
        await runningGatus.stop().catch(() => undefined);
        await runningPrometheus.stop().catch(() => undefined);
        await runningMaintainerr.stop().catch(() => undefined);
        await runningTautulli.stop().catch(() => undefined);
        await runningPlex.stop().catch(() => undefined);
        await runningBazarr.stop().catch(() => undefined);
        await runningArr.stop().catch(() => undefined);
        await oidc!.stop();
        await pg.stop();
      },
    };
  } catch (err) {
    // Partial-boot cleanup, best effort in reverse order.
    build?.kill('SIGKILL');
    if (dev) await killDevServer(dev).catch(() => undefined);
    if (smtp) await smtp.stop().catch(() => undefined);
    if (libretto) await libretto.stop().catch(() => undefined);
    if (kapowarr) await kapowarr.stop().catch(() => undefined);
    if (sabnzbd) await sabnzbd.stop().catch(() => undefined);
    if (lazylibrarian) await lazylibrarian.stop().catch(() => undefined);
    if (openlibrary) await openlibrary.stop().catch(() => undefined);
    if (goodreads) await goodreads.stop().catch(() => undefined);
    if (books) await books.stop().catch(() => undefined);
    if (authentik) await authentik.stop().catch(() => undefined);
    if (openWebUi) await openWebUi.stop().catch(() => undefined);
    if (gatus) await gatus.stop().catch(() => undefined);
    if (prometheus) await prometheus.stop().catch(() => undefined);
    if (maintainerr) await maintainerr.stop().catch(() => undefined);
    if (tautulli) await tautulli.stop().catch(() => undefined);
    if (plex) await plex.stop().catch(() => undefined);
    if (bazarr) await bazarr.stop().catch(() => undefined);
    if (arr) await arr.stop().catch(() => undefined);
    if (oidc) await oidc.stop().catch(() => undefined);
    await pg.stop().catch(() => undefined);
    throw err;
  }
}
