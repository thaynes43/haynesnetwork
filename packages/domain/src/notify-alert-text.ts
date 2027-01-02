// DESIGN-057 D-01. Only the visible Trash and SMART text is shared. Each channel
// owns its destinations, eligibility and delivery. No database or transport imports.
import type { NotifyOutboxEventType } from '@hnet/db';

/** Compact decimal bytes ("114 GB", "1.4 TB") — owner-facing copy, not exact IEC. */
function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 GB';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let value = n;
  let i = 0;
  while (value >= 1000 && i < units.length - 1) {
    value /= 1000;
    i += 1;
  }
  const digits = value >= 10 || i <= 2 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[i]}`;
}

/** A short date ("Sep 4") in the owner's timezone. */
function formatDate(iso: unknown, tz: string): string {
  if (typeof iso !== 'string') return 'soon';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'soon';
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: tz }).format(
    d,
  );
}

/** A clock time ("11:04 PM") in the owner's timezone — for the final-warning "closes at <time>". */
function formatClockTime(iso: unknown, tz: string): string {
  if (typeof iso !== 'string') return 'soon';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'soon';
  return new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: tz,
  }).format(d);
}

const num = (v: unknown): number => (typeof v === 'number' ? v : 0);
const plural = (n: number): string => (n === 1 ? '' : 's');

/** ADR-040 / DESIGN-020 — map a SMART transition reason code to owner-facing copy. */
function smartReasonLabel(reason: unknown): string {
  switch (reason) {
    case 'smart_status':
      return 'SMART status FAILED';
    case 'media_errors':
      return 'media errors climbing';
    case 'available_spare':
      return 'available spare crossed its threshold';
    case 'critical_warning':
      return 'a new critical-warning bit';
    case 'wear_80':
      return 'wear crossed 80%';
    case 'wear_90':
      return 'wear crossed 90%';
    default:
      return typeof reason === 'string' ? reason : 'SMART degradation';
  }
}

export function renderAlertText(
  event: Extract<NotifyOutboxEventType, `batch_${string}` | `smart_${string}`>,
  p: Record<string, unknown>,
  tz: string,
): { title: string; message: string } {
  const kindLabel = p.mediaKind === 'movie' ? 'Movies' : 'TV';
  switch (event) {
    case 'batch_created': {
      const items = num(p.itemCount);
      return {
        title: `New ${kindLabel} batch`,
        message: `${items} item${plural(items)}, ${formatBytes(num(p.totalBytes))} — review it`,
      };
    }
    case 'batch_leaving_soon': {
      const items = num(p.pendingCount);
      const date = formatDate(p.expiresAt, tz);
      return {
        title: `${kindLabel} batch is Leaving Soon`,
        message: `Leaves ${date} — ${items} item${plural(items)} still slated; save window open until then`,
      };
    }
    case 'batch_leaving_soon_reminder': {
      const items = num(p.pendingCount);
      const date = formatDate(p.expiresAt, tz);
      return {
        title: `${kindLabel} batch leaves ${date}`,
        message: `Last chance — ${items} item${plural(items)} still slated. Save the ones you want before it sweeps.`,
      };
    }
    case 'batch_final_warning': {
      // DESIGN-015 amendment (2026-07-09) — the configurable last-call ping, N hours before close.
      const items = num(p.pendingCount);
      const time = formatClockTime(p.expiresAt, tz);
      return {
        title: `Last call — ${kindLabel} batch`,
        message: `Last call: the ${kindLabel} batch closes at ${time} — ${items} item${plural(items)} still slated. Save anything you want to keep.`,
      };
    }
    case 'batch_swept': {
      const items = num(p.deletedCount);
      return {
        title: `${kindLabel} batch swept`,
        message: `Deleted ${items} item${plural(items)}, freed ${formatBytes(num(p.reclaimedBytes))}.`,
      };
    }
    case 'smart_degraded': {
      const label = typeof p.label === 'string' ? p.label : 'A drive';
      const pool = typeof p.pool === 'string' ? ` (${p.pool})` : '';
      const reasons = Array.isArray(p.reasons)
        ? p.reasons.map(smartReasonLabel).join(', ')
        : 'a critical SMART change';
      return {
        title: `⚠️ Drive health: ${label}${pool}`,
        message: `Critical SMART change — ${reasons}. Check the Hardware tab.`,
      };
    }
    case 'smart_recovered': {
      const label = typeof p.label === 'string' ? p.label : 'A drive';
      const pool = typeof p.pool === 'string' ? ` (${p.pool})` : '';
      return {
        title: `Drive recovered: ${label}${pool}`,
        message: 'SMART health is back to passing.',
      };
    }
  }
}
