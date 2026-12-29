// DESIGN-055 D-16 (OpenProject #1562) — what the Checked Swap's worker and staff tool need around the engine: the clients
// built from the environment, for the `episode-fix` sync mode and `repair-guide.ts fix-start`.
import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import { assertSabnzbdEnv } from '@hnet/downloads';
import { SabnzbdReadClient } from '@hnet/downloads/read';
import { arrClientBundleFromEnv } from './arr-clients';
import type { EpisodeFixEngineDeps, FixDownloadClient } from './episode-fix-engine';
import { seerrIssueReaderFromEnv } from './seerr-issues';

/** SABnzbd's own list of jobs, running and finished: a second copy of a held download shows here before Sonarr lists it. */
export function sabnzbdFixClient(sab: Pick<SabnzbdReadClient, 'getQueue' | 'listHistory'>): FixDownloadClient {
  return {
    async jobs() {
      // The queue first: a job that finishes between the two reads is then seen twice, never missed.
      const running = await sab.getQueue();
      const finished = await sab.listHistory({ archive: false });
      return [
        ...running.map((j) => ({ id: j.nzoId, name: j.name, finishedAt: null })),
        // A finished job with no time counts as finished just now: too careful is better than missed.
        ...finished.map((j) => ({ id: j.nzoId, name: j.name, finishedAt: j.completedAt ?? new Date() })),
      ];
    },
  };
}

/**
 * The worker's clients. SONARR_, RADARR_, LIDARR_ and BAZARR_API_KEY (the *arr bundle) and SABNZBD_API_KEY are required:
 * without the download client D-16 decision 3's check for a second copy would be skipped. SEERR_API_KEY is optional; without
 * it a spare episode that would complete its season is never used.
 */
export function episodeFixDepsFromEnv(env: Record<string, string | undefined> = process.env): Pick<EpisodeFixEngineDeps, 'arr' | 'seerr' | 'downloadClient' | 'owner'> {
  return {
    arr: arrClientBundleFromEnv(env),
    seerr: seerrIssueReaderFromEnv(env),
    downloadClient: sabnzbdFixClient(new SabnzbdReadClient({ ...assertSabnzbdEnv(env), timeoutMs: 60_000 })),
    owner: `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`,
  };
}
