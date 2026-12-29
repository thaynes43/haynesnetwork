// DESIGN-055 D-16 (OpenProject #1562) — what the Checked Swap's worker and staff tool need around the engine: the clients
// built from the environment, for the `episode-fix` sync mode and `repair-guide.ts fix-start`.
import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import { assertSabnzbdEnv } from '@hnet/downloads';
import { SabnzbdWriteClient } from '@hnet/downloads/write';
import { arrClientBundleFromEnv } from './arr-clients';
import type { EpisodeFixEngineDeps, FixDownloadClient } from './episode-fix-engine';
import { seerrIssueReaderFromEnv } from './seerr-issues';

/**
 * SABnzbd's own list of jobs, running and finished: a second copy of a held download shows here before Sonarr lists it. And
 * the removal of the run's own job, which the engine alone decides on and records (D-16 decision 11).
 */
export function sabnzbdFixClient(sab: Pick<SabnzbdWriteClient, 'getQueue' | 'listHistory' | 'removeJob'>, baseUrl: string): FixDownloadClient {
  const url = new URL(baseUrl);
  return {
    address: { host: url.hostname, port: Number(url.port) || (url.protocol === 'https:' ? 443 : 80) },
    remove: (id) => sab.removeJob(id),
    async jobs() {
      // The queue first: a job that finishes between the two reads is then seen twice, never missed.
      const running = await sab.getQueue();
      const finished = await sab.listHistory({ archive: false });
      return [
        ...running.map((j) => ({ id: j.nzoId, name: j.name, finishedAt: null, ...(j.addedAt ? { addedAt: j.addedAt } : {}) })),
        // A finished job with no time counts as finished just now: too careful is better than missed.
        ...finished.map((j) => ({ id: j.nzoId, name: j.name, finishedAt: j.completedAt ?? new Date(), ...(j.addedAt ? { addedAt: j.addedAt } : {}) })),
      ];
    },
  };
}

/**
 * The worker's clients. SONARR_, RADARR_, LIDARR_ and BAZARR_API_KEY (the *arr bundle) and SABNZBD_API_KEY are required:
 * without the download client nobody could watch the download (D-16 decisions 3 and 11). SEERR_API_KEY is optional; without
 * it a spare episode that would complete its season is never used.
 */
export function episodeFixDepsFromEnv(env: Record<string, string | undefined> = process.env): Pick<EpisodeFixEngineDeps, 'arr' | 'seerr' | 'downloadClient' | 'owner'> {
  const sab = assertSabnzbdEnv(env);
  return {
    arr: arrClientBundleFromEnv(env),
    seerr: seerrIssueReaderFromEnv(env),
    downloadClient: sabnzbdFixClient(new SabnzbdWriteClient({ ...sab, timeoutMs: 60_000 }), sab.baseUrl),
    owner: `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`,
  };
}
