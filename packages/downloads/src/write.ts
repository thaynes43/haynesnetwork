// @hnet/downloads/write — the WRITE surface (the MAM-governor gate seam). ADR-054: the ONLY sanctioned
// downloads-stack write is TOGGLING the MyAnonaMouse Prowlarr indexer's `enable` flag (pause the torrent
// fallback near the rank cap; resume when headroom returns). This entrypoint may be imported ONLY by
// packages/domain (the governor evaluator) — enforced by the arr-write-import-guard test, extended to cover
// `@hnet/downloads/write`. Exercised exclusively via fetch stubs in tests; never in @hnet/sync.
//
// Seam choice (ADR-054 C-01): Prowlarr's OWN indexer `enable` flag, NOT the LazyLibrarian provider toggle.
// Prowlarr owns LL's provider entries through its LazyLibrarian application (syncLevel=fullSync, verified
// live): a manual LL-side `enabled` edit is CLOBBERED by the next fullSync (it re-enabled a manually
// disabled provider within the hour), so the LL-side seam is NOT durable. Disabling the Prowlarr indexer,
// by contrast, TRIGGERS a fullSync that propagates `enabled=false` down to LL's Torznab_0 (verified live:
// within ~6s LL listNabProviders flips MAM Enabled 1→0 and config.ini drops the `enabled` line), so LL
// stops QUERYING the provider entirely — no failed Torznab searches, so LL's provider-failure blocklist is
// never tripped. Re-enabling propagates back cleanly. Single durable seam, blast radius = the MAM indexer.
//
// GET-then-PUT discipline (owner ruling 2026-07-11 (d)): the toggle GETs the FULL indexer object and PUTs
// it back with ONLY `enable` changed — it never rewrites priority/fields/categories (Prowlarr indexer
// priority is owner-tuned to 50 to pin usenet-first via the LL dlpriority = 51 − priority mapping).
import { rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { z } from 'zod';
import { DownloadsHttpError, DownloadsPathError } from './errors';
import { isDirectChildOf, nodeDownloadPathFs, type DownloadPathFs } from './paths';
import {
  ProwlarrReadClient,
  SabnzbdReadClient,
  type ProwlarrReadClientOptions,
  type SabnzbdReadClientOptions,
} from './read';

/** Prowlarr's PUT echoes the updated indexer; we only assert `enable` came back as requested. */
const prowlarrPutEchoSchema = z.object({ enable: z.boolean().optional() }).passthrough();

// Inspect only bounded validation JSON. Remote values are evidence for a fixed category, never output.
async function mamSaveRefusal(res: Response): Promise<string | undefined> {
  if (res.status !== 400 || !res.body) return undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let raw = '';
    let bytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 32 * 1024) {
        void reader.cancel().catch(() => {});
        return undefined;
      }
      raw += decoder.decode(value, { stream: true });
    }
    raw += decoder.decode();
    const validation = z
      .array(z.object({ propertyName: z.string(), errorMessage: z.string() }))
      .safeParse(JSON.parse(raw));
    if (
      validation.success &&
      validation.data.some(({ errorMessage }) =>
        /\byou are not signed in\b|\bmam_id\s+(?:expired|invalid)\b/i.test(
          errorMessage,
        ),
      )
    ) {
      return 'mam_auth_invalid: MAM session expired, invalid, or not signed in';
    }
  } catch {
    // A failed diagnostic read/parse must preserve the original refused-save HTTP error.
    // Cancel too, so an undecodable body's unread tail cannot hold the connection open.
    void reader?.cancel().catch(() => {});
  } finally {
    reader?.releaseLock();
  }
  return undefined;
}

export type ProwlarrWriteClientOptions = ProwlarrReadClientOptions;

/**
 * The confined Prowlarr WRITE client. Its ONE method flips the MAM indexer's `enable` flag via a
 * GET-then-PUT of the full indexer object (`GET /api/v1/indexer/{id}` → set `enable` → `PUT
 * /api/v1/indexer/{id}`, verified live: PUT → HTTP 202). A non-2xx (or a non-boolean echo) throws so the
 * governor never records a gate change that did not actually take. Idempotent: PUTting the current value
 * back is a harmless no-op the evaluator avoids by reading first.
 */
export class ProwlarrWriteClient extends ProwlarrReadClient {
  constructor(options: ProwlarrWriteClientOptions) {
    super(options);
  }

  /** GET the indexer, set ONLY `enable`, PUT the full object back. */
  async setIndexerEnabled(indexerId: number, enabled: boolean): Promise<void> {
    const current = await this.getIndexer(indexerId);
    const body = { ...current, enable: enabled };
    const url = `${this.base}/api/v1/indexer/${indexerId}`;
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method: 'PUT',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          'X-Api-Key': this.apiKey,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      throw new DownloadsHttpError(
        url,
        undefined,
        err instanceof Error ? err.message : String(err),
      );
    }
    if (!res.ok) {
      const isMam = [current.definitionName, current.name].some(
        (name) => typeof name === 'string' && /^myanonamouse$/i.test(name),
      );
      throw new DownloadsHttpError(url, res.status, isMam ? await mamSaveRefusal(res) : undefined);
    }
    // Prowlarr PUT echoes the updated indexer; confirm the flag took (a 200/202 with the old value would
    // be a phantom success). An empty/near-empty body is tolerated (some builds 202 with no echo).
    const raw = await res.text();
    if (raw.trim() !== '') {
      const parsed = prowlarrPutEchoSchema.safeParse(JSON.parse(raw));
      if (parsed.success && parsed.data.enable !== undefined && parsed.data.enable !== enabled) {
        throw new DownloadsHttpError(
          url,
          res.status,
          `indexer enable did not take (wanted ${enabled}, got ${parsed.data.enable})`,
        );
      }
    }
  }
}

// ---------------------------------------------------------------------------
// ADR-095 / DESIGN-046 D-18 — the queue janitor's LazyLibrarian write-backs on the downloads stack. Confined to
// packages/domain like every @hnet/downloads/write export (the arr-write-import-guard test).
// ---------------------------------------------------------------------------

/** SAB's answer to a delete: `{ status: true }`. A history delete says true for an unknown id too, a queue delete false. */
const sabStatusSchema = z.object({ status: z.boolean().optional(), error: z.string().optional() }).passthrough();

/**
 * One job id of SABnzbd: `str(uuid.uuid4())` since version 5 (nzbqueue.py), `SABnzbd_nzo_...` before it, which old jobs keep.
 * SABnzbd compares ids letter by letter, so capitals name no job. Its delete also takes the words all, failed and completed,
 * and lists: none of those may pass.
 */
const SAB_JOB_ID = /^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|SABnzbd_nzo_\w+)$/;

/**
 * The confined SABnzbd WRITE client, with one method for each of its two callers.
 *
 * `deleteHistoryJob` deletes a job from SABnzbd's history (`mode=history&name=delete&value=<nzo_id>`), which SABnzbd
 * archives (its default). That is the janitor's LazyLibrarian `bad_release`: once SABnzbd no longer shows the job,
 * LazyLibrarian reads the snatch as 0% and aborts it after its task age (Failed, the format Wanted again). It never passes
 * `del_files` and never touches a completed folder; the folder is the `leftover` class's business.
 *
 * `removeJob` is the Checked Swap's (ADR-130 / DESIGN-055 D-16 decision 11).
 */
export class SabnzbdWriteClient extends SabnzbdReadClient {
  constructor(options: SabnzbdReadClientOptions) {
    super(options);
  }

  /** Both deletes also take words and lists, so nothing but one whole id is sent. */
  private oneJob(nzoId: string): void {
    if (!SAB_JOB_ID.test(nzoId)) throw new DownloadsHttpError(`${this.base}/api?name=delete`, undefined, 'not the id of one SABnzbd job');
  }

  async deleteHistoryJob(nzoId: string): Promise<void> {
    this.oneJob(nzoId);
    const data = await this.getJson({ mode: 'history', name: 'delete', value: nzoId }, sabStatusSchema);
    if (data.status === false) {
      throw new DownloadsHttpError(`${this.base}/api?mode=history&name=delete`, undefined, 'SABnzbd refused the delete');
    }
  }

  /**
   * Remove one job, running or finished, with its files: the two calls Sonarr itself makes (`mode=queue` and `mode=history`,
   * `name=delete&del_files=1`). Both are sent, because the job may finish in between; the one that does not know the id does
   * nothing. `archive=0` takes the job out of the history for good: a completed job that is only archived, SABnzbd's default,
   * makes its duplicate check refuse the same release when it is taken again. SABnzbd deletes the files of a running or failed
   * job, never the folder of a completed one, and it ignores the delete of a job it is verifying, repairing or unpacking. It
   * answers all of these with success, so the caller reads the lists again and repeats the request. Its one caller,
   * episode-fix-engine.ts, sends only an id proved to be the download of its own grab.
   */
  async removeJob(nzoId: string): Promise<void> {
    this.oneJob(nzoId);
    for (const where of [{ mode: 'queue' }, { mode: 'history', archive: 0 }]) {
      const { error } = await this.getJson({ ...where, name: 'delete', del_files: 1, value: nzoId }, sabStatusSchema);
      // `status: false` alone also means that this list does not know the job. A refusal says why.
      if (error) throw new DownloadsHttpError(`${this.base}/api?mode=${where.mode}&name=delete`, undefined, `SABnzbd refused the delete: ${error}`);
    }
  }
}

/** The filesystem calls the cleaner makes: the probe's reads plus the recursive remove (injectable for tests). */
export interface DownloadFolderFs extends DownloadPathFs {
  rm(path: string, options: { recursive: true; force: false }): Promise<void>;
}

const nodeDownloadFolderFs: DownloadFolderFs = { ...nodeDownloadPathFs, rm };

/**
 * The confined delete behind the janitor's LazyLibrarian `leftover` class: remove ONE completed SABnzbd job folder.
 * It re-checks, immediately before the remove, that the folder is a direct child of the configured download root
 * (lexically and by real path), a real directory and not a symlink; anything else throws DownloadsPathError and
 * nothing is touched. The caller (packages/domain) has already confirmed every library copy the download recorded.
 * `rm` removes symlinks inside the folder as links, never their targets.
 */
export class DownloadFolderCleaner {
  private readonly fs: DownloadFolderFs;

  constructor(
    readonly downloadRoot: string,
    fs: DownloadFolderFs = nodeDownloadFolderFs,
  ) {
    this.fs = fs;
  }

  async removeFolder(path: string): Promise<void> {
    if (!isDirectChildOf(path, this.downloadRoot)) throw new DownloadsPathError(path, 'not a direct child of the root');
    const target = resolve(path);
    let st: Awaited<ReturnType<DownloadPathFs['lstat']>>;
    try {
      st = await this.fs.lstat(target);
    } catch {
      throw new DownloadsPathError(path, 'missing');
    }
    if (st.isSymbolicLink()) throw new DownloadsPathError(path, 'a symlink');
    if (!st.isDirectory()) throw new DownloadsPathError(path, 'not a directory');
    const [realTarget, realRoot] = await Promise.all([this.fs.realpath(target), this.fs.realpath(this.downloadRoot)]);
    if (dirname(realTarget) !== realRoot) throw new DownloadsPathError(path, 'resolves outside the root');
    await this.fs.rm(realTarget, { recursive: true, force: false });
  }
}
