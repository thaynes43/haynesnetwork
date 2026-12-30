// DESIGN-055 D-16 (OpenProject #1562) — what the Checked Swap's worker and staff tool need around the engine: the clients
// built from the environment, for the `episode-fix` sync mode and `repair-guide.ts fix-start`.
import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import { assertSabnzbdEnv } from '@hnet/downloads';
import { SabnzbdWriteClient } from '@hnet/downloads/write';
import { arrClientBundleFromEnv } from './arr-clients';
import { fixClientAddress } from './episode-fix-client';
import type { EpisodeFixEngineDeps, FixDownloadClient, FixJob } from './episode-fix-engine';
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
      for (const j of await sab.getQueue(signal)) jobs.set(j.nzoId, { id: j.nzoId, name: j.name });
      // A job leaves the queue when it is fetched. The history also lists what is still verified, repaired or unpacked. Only a completed job keeps a folder.
      for (const j of await sab.listHistory({ archive: false }, signal)) jobs.set(j.nzoId, { id: j.nzoId, name: j.name, ...(j.status === 'Completed' && j.storage ? { folder: j.storage } : {}) });
      for (const j of await sab.getQueue(signal)) {
        const sure = j.status === 'Downloading' && j.mb !== undefined && j.mbLeft !== undefined && j.mbPerSecond !== undefined;
        jobs.set(j.nzoId, { id: j.nzoId, name: j.name, ...(sure ? { left: { mb: j.mbLeft!, ofMb: j.mb!, mbPerSecond: j.mbPerSecond! } } : {}) });
      }
      return [...jobs.values()];
    },
  };
}

/**
 * The oldest image that can take over an open Fix Run of this one, and that leaves its download and its files alone while the run is
 * open (DESIGN-055 D-16 decision 15). Raise it with every change after which an older image would do either wrong: another meaning
 * of what is saved on a run or an attempt, or a step whose state an older image does not know. A newer image always takes over. The
 * release that raises it has older janitor jobs and web pods beside it for a while, so its notes must ask for the switch off and no open run.
 */
export const EPISODE_FIX_OLDEST_IMAGE = 'v0.134.0';
/**
 * The oldest image that may run with the engine on (decision 15): its worker starts nothing new after an hour, so that its time limit
 * does not kill it in the middle of an exchange, and it says which runs need a person. An older one can take a run over, but the
 * switch has to be off. This is the release that OP1614 is in.
 */
export const EPISODE_FIX_OLDEST_IMAGE_ENGINE_ON = 'v0.135.0';
/** Is release `a` older than (< 0), the same as (0) or newer than (> 0) `b`? Null: one of them is not a release tag. */
export function compareReleases(a: string, b: string): number | null {
  const parts = (v: string) => /^v(\d+)\.(\d+)\.(\d+)$/.exec(v)?.slice(1).map(Number);
  const [x, y] = [parts(a), parts(b)];
  if (!x || !y) return null;
  return x.map((n, i) => n - y[i]!).find((d) => d !== 0) ?? 0;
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
