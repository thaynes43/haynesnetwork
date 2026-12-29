'use client';

// DESIGN-055 D-07 (OP1559) — the download a Force Search press found on its way: what it is, how far along it is. Shown
// by Force Search's own step, and by "Search again" on a finished Fix or Force Search, which then searches nothing.
import { ProgressMeter } from '@hnet/ui';
import { downloadStatusText, progressDetail, progressPercent, type SearchPlanDownload } from '@/lib/force-search-guide';

export function QueuedDownload({ download, label }: { download: SearchPlanDownload; label: string }) {
  return (
    <div className="repair-guide__card">
      <span className="repair-guide__card-label">In the download queue</span>
      <span className="repair-guide__release">{download.title ?? label}</span>
      <span>{downloadStatusText(download)}</span>
      <ProgressMeter
        pct={progressPercent(download.progress) ?? undefined}
        tone="progress"
        detail={progressDetail(download)}
        label={`How far along the download for ${label} is`}
      />
    </div>
  );
}

/** "Search again" on a finished Fix found something already on its way: the download, and that nothing was sent. */
export function RetryOnItsWay({ download, label }: { download: SearchPlanDownload | null; label: string }) {
  return (
    <div role="status">
      <p>
        <strong>Already on its way</strong>
      </p>
      {download ? <QueuedDownload download={download} label={label} /> : null}
      <p className="muted">Nothing was searched, so nothing is lost.</p>
    </div>
  );
}
