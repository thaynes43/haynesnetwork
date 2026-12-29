// e2e milestone helper (ADR-028 / PLAN-015) — land the `imported` ledger milestone the
// sync cron would ingest in production, then run the real `completeFixRequests` matcher
// so open fixes flip to their durable terminal. Lets the action-feedback spec walk a
// fix through queued → downloading → importing → COMPLETED without a cron, and leaves
// no forever-open rows behind for later specs. Run as a tsx SUBPROCESS from the spec
// (same CJS-transform reason as seed-ledger.ts):
//
//   DATABASE_URL=… tsx e2e/support/ingest-import.ts <mediaItemId> <sonarr|radarr|lidarr> [childId] [downloadId]
//
// With a downloadId (Sonarr episodes), the event names the download and the file now on the episode, and the matcher
// reads the stub Sonarr as the sync does: an episode Fix closes only on its own search's import (DESIGN-055 D-15).
//
// The first argument may also be `tvdb:<id>` / `tmdb:<id>` (resolved with a read): DESIGN-052 D-26 / Q-14 — the Trash
// spec lands a fresh download import on a title so the Age Guard keeps it, whatever ran before it.
//
// Deliberately goes THROUGH the @hnet/domain single-writers (ingestLedgerEvents +
// completeFixRequests) — never a direct table write (the no-direct-state-writes guard
// scans this file too).
import { getPool } from '@hnet/db';
import { arrClientBundleFromEnv, completeFixRequests, ingestLedgerEvents } from '@hnet/domain';

async function resolveMediaItemId(arg: string | undefined, source: string | undefined): Promise<string | undefined> {
  const m = arg === undefined ? null : /^(tvdb|tmdb):(\d+)$/.exec(arg);
  if (m === null) return arg;
  const column = m[1] === 'tvdb' ? 'tvdb_id' : 'tmdb_id';
  const { rows } = await getPool().query<{ id: string }>(
    `SELECT id FROM media_items WHERE arr_kind = $1 AND ${column} = $2 AND deleted_from_arr_at IS NULL LIMIT 1`,
    [source, Number(m[2])],
  );
  if (rows[0] === undefined) throw new Error(`no ${source} media item with ${arg}`);
  return rows[0].id;
}

async function main(): Promise<void> {
  const source = process.argv[3];
  const mediaItemId = await resolveMediaItemId(process.argv[2], source);
  const childId = process.argv[4] !== undefined ? Number(process.argv[4]) : undefined;
  if (!mediaItemId || (source !== 'sonarr' && source !== 'radarr' && source !== 'lidarr')) {
    throw new Error(
      `usage: tsx ingest-import.ts <mediaItemId> <sonarr|radarr|lidarr> [childId]  (got '${mediaItemId}' '${source}')`,
    );
  }
  if (childId !== undefined && !Number.isInteger(childId)) {
    throw new Error(`childId must be an integer (got '${process.argv[4]}')`);
  }

  const downloadId = process.argv[5];
  const sonarr = downloadId === undefined ? undefined : arrClientBundleFromEnv().read.sonarr;
  let evidence = {};
  if (sonarr) {
    const seriesId = Number(process.env.E2E_SERIES_ID);
    const episode = (await sonarr.listEpisodes(seriesId)).find((e) => e.id === childId);
    const file = (await sonarr.listEpisodeFileReleases(seriesId)).find((f) => f.id === episode?.episodeFileId);
    if (!file) throw new Error(`no file on episode ${childId}`);
    evidence = {
      arrInstanceId: 'main',
      seriesId,
      downloadId,
      downloadClient: 'SABnzbd',
      episodeFileId: file.id,
      size: file.size,
    };
  }

  const now = new Date();
  const childPayload =
    childId === undefined
      ? {}
      : source === 'lidarr'
        ? { albumId: childId }
        : { episodeId: childId };
  await ingestLedgerEvents({
    source,
    events: [
      {
        mediaItemId,
        eventType: 'imported',
        source,
        sourceEventId: `e2e:feedback-import:${now.getTime()}`,
        occurredAt: now,
        payload: {
          rawEventType: 'downloadFolderImported',
          sourceTitle: 'E2E.Replacement.1080p.WEB-DL',
          ...childPayload,
          ...evidence,
        },
      },
    ],
  });
  const { completed } = await completeFixRequests({ sonarr });
  console.log(
    `[ingest-import] imported milestone landed for ${mediaItemId} (${source}${
      childId !== undefined ? `, child ${childId}` : ''
    }); ${completed.length} fix(es) completed`,
  );
  await getPool().end();
}

main().catch((err: unknown) => {
  console.error('[ingest-import] failed:', err);
  process.exit(1);
});
