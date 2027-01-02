// DESIGN-055 D-16 (OpenProject #1562) — what the Checked Swap's worker and staff tool need around the engine: the clients
// built from the environment, for the `episode-fix` sync mode and `repair-guide.ts fix-start`.
import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import { assertSabnzbdEnv, sabnzbdFastEnv, type SabnzbdConfig } from '@hnet/downloads';
import { SabnzbdWriteClient } from '@hnet/downloads/write';
import { arrClientBundleFromEnv } from './arr-clients';
import { fixClientAddress, fixClientAt } from './episode-fix-client';
import { episodeFixErrorText, type EpisodeFixEngineDeps, type FixDownloadClient, type FixJob } from './episode-fix-engine';
import { seerrIssueReaderFromEnv } from './seerr-issues';

/**
 * SABnzbd's own list of jobs, running and finished: a second copy of a held download shows here before Sonarr lists it. And
 * the removal of the run's own job, which the engine alone decides on and records (D-16 decision 11).
 */
export function sabnzbdFixClient(sab: Pick<SabnzbdWriteClient, 'getQueue' | 'listHistory' | 'removeJob'>, baseUrl: string): FixDownloadClient {
  return {
    address: fixClientAddress(baseUrl),
    remove: (id) => sab.removeJob(id),
    async jobs(signal) {
      // The queue first, for a job that finishes in between. The queue once more, for one whose repair needs more blocks: that
      // goes from the history back to the queue, with its old id. The later answer about a job counts.
      const jobs = new Map<string, FixJob>();
      const of = (j: { category: string | null }) => (j.category ? { category: j.category } : {});
      for (const j of await sab.getQueue(signal)) jobs.set(j.nzoId, { id: j.nzoId, name: j.name, ...of(j) });
      // A job leaves the queue when it is fetched. The history also lists what is still verified, repaired or unpacked. Only a completed job keeps a folder.
      for (const j of await sab.listHistory({ archive: false }, signal)) jobs.set(j.nzoId, { id: j.nzoId, name: j.name, ...of(j), ...(j.status === 'Completed' && j.storage ? { folder: j.storage } : {}), ...(j.status === 'Completed' && j.completedAt ? { finishedAt: j.completedAt } : {}), ...(j.status === 'Failed' ? { failed: true as const } : {}) });
      for (const j of await sab.getQueue(signal)) {
        const sure = j.status === 'Downloading' && j.mb !== undefined && j.mbLeft !== undefined && j.mbPerSecond !== undefined;
        jobs.set(j.nzoId, { id: j.nzoId, name: j.name, ...of(j), ...(sure ? { left: { mb: j.mbLeft!, ofMb: j.mb!, mbPerSecond: j.mbPerSecond! } } : {}) });
      }
      return [...jobs.values()];
    },
  };
}

/**
 * The last release that can NOT take over an open Fix Run of this image (DESIGN-055 D-16 decision 15). Every later one can. It names a
 * release that exists, because nobody knows the number of the next one. Set it with every change after which an older image would misread
 * what is saved on a run or an attempt, or would not know a step's state: to the version in the root package.json, with a part of the
 * change's title for the test `the last release that cannot take a run over`, long enough that no other line of a changelog has it. That
 * test fails when a release without the change came first.
 * The older janitor jobs and web pods run beside the new worker for a while, so say in the PR whether the switch has to be off for that.
 *
 * Another show of the same name (OpenProject #1629): an older image does not know this cause. It checks the new copy by the wider limit, so the
 * other show can come in again. From v0.135.0 back there is more: a grab says which of the two SABnzbds it named (#1623), and such an image looks
 * for every download in the first one, finds none, and takes the mark off while the other one still has it.
 */
export const EPISODE_FIX_LAST_IMAGE_BEFORE = { release: 'v0.138.1', change: 'recognise another show of the same name' } as const;
/**
 * The last release without the Fix button (DESIGN-055 D-16 step 3). It can take a run over, but it does not know that a viewer waits for one: it
 * writes technical text into the ticket, which the whole Helpdesk reads, and ends a run that waits for its turn as not fixed.
 */
export const ONE_PRESS_LAST_IMAGE_BEFORE = { release: 'v0.136.0', change: 'one press on Fix repairs an episode' } as const;
/**
 * The last release that does not know the Staging Show (DESIGN-055 D-16 decision 16). It takes over every other run. One that uses that show it
 * cannot take: the database refuses it (`episode_fix_runs_lease_knows`), so the run would stand still, with the episode empty at worst.
 */
export const STAGING_SHOW_LAST_IMAGE_BEFORE = { release: 'v0.139.0', change: 'a staging show, so that Fix can repair' } as const;
/** Is release `a` older than (< 0), the same as (0) or newer than (> 0) `b`? Null: one of them is not a release tag. */
export function compareReleases(a: string, b: string): number | null {
  const parts = (v: string) => /^v(\d+)\.(\d+)\.(\d+)$/.exec(v)?.slice(1).map(Number);
  const [x, y] = [parts(a), parts(b)];
  if (!x || !y) return null;
  return x.map((n, i) => n - y[i]!).find((d) => d !== 0) ?? 0;
}

/**
 * The worker's clients. SONARR_, RADARR_, LIDARR_ and BAZARR_API_KEY (the *arr bundle) and SABNZBD_API_KEY are required:
 * without the download client nobody could watch the download (D-16 decisions 3 and 11). SABNZBD_FAST_API_KEY is optional: without
 * it no Fix downloads for a show that Sonarr sends to that client. SEERR_API_KEY is optional; without
 * it a spare episode that would complete its season is never used. Its Sonarr is the whole one: a run looks for its own download on the
 * Staging Show, which every other reader of this app leaves out.
 */
export function episodeFixDepsFromEnv(env: Record<string, string | undefined> = process.env): Pick<EpisodeFixEngineDeps, 'arr' | 'seerr' | 'downloadClients' | 'owner'> {
  const first = assertSabnzbdEnv(env);
  const fast = sabnzbdFastEnv(env);
  const client = (sab: SabnzbdConfig) => sabnzbdFixClient(new SabnzbdWriteClient({ ...sab, timeoutMs: 60_000 }), sab.baseUrl);
  return {
    arr: arrClientBundleFromEnv(env, { wholeSonarr: true }),
    seerr: seerrIssueReaderFromEnv(env),
    downloadClients: [client(first), ...(fast ? [client(fast)] : [])],
    owner: `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`,
  };
}

/** For staff: does the client at `at` (`fixClientAt`) answer with the key this app has for it? */
export async function fixClientAnswers(at: string, clients = () => episodeFixDepsFromEnv().downloadClients): Promise<string> {
  try {
    const client = clients().find((c) => fixClientAt(c.address) === at);
    return client ? `it answers and lists ${(await client.jobs()).length} job(s)` : 'this app has no key for it';
  } catch (err) {
    return `it could not be asked: ${episodeFixErrorText(err)}`;
  }
}
