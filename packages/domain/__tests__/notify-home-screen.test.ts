import { describe, expect, it } from 'vitest';
import { NOTIFY_OUTBOX_EVENT_TYPES, type NotifyOutboxEventType } from '@hnet/db/schema';
import { encodeHomeScreenPush, renderHomeScreenNotification } from '../src/notify-home-screen';
import { renderOutboxMessage } from '../src/notify-outbox';

const TZ = 'America/New_York';
const ORIGIN = 'https://app.invalid';
const TICKET = '00000000-0000-4000-8000-000000000123';

// Untrusted URLs and free-form ticket content never supply phone text or a destination.
function fixture(eventType: NotifyOutboxEventType, facts: Record<string, unknown> = {}) {
  return {
    channel: 'pushover' as const,
    eventType,
    payload: {
      url: 'https://elsewhere.invalid',
      navigate: '//elsewhere.invalid',
      title: 'private title',
      body: 'private message',
      authorName: 'private author',
      mediaTitle: 'private media',
      ...facts,
    },
  };
}

type Row = ReturnType<typeof fixture>;

function expectPush(row: Row, path: string, title: string, body: string) {
  const notification = { title, body, navigate: ORIGIN + path };
  expect(renderHomeScreenNotification(row, TZ)).toEqual(notification);
  const json = encodeHomeScreenPush(row, TZ);
  expect(json).not.toBeNull();
  expect(JSON.parse(json!)).toEqual({ web_push: 8030, notification });
  expect(Buffer.byteLength(json!)).toBeLessThanOrEqual(1024);
}

function expectSameDestination(row: Row, path: string) {
  const message = renderOutboxMessage(row, TZ)!;
  const url = new URL(message.url!);
  expect(url.pathname + url.search + url.hash).toBe(path);
  expect(renderHomeScreenNotification(row, TZ)?.navigate).toBe(ORIGIN + url.pathname + url.search);
  return message;
}

// Expected strings captured from the original Pushover renderer, independent of the shared formatter.
function expectSharedText(
  row: Row,
  path: string,
  title: string,
  message: string,
  urlTitle: string,
) {
  const original = expectSameDestination(row, path);
  const expected = { title, message, url: new URL(path, original.url).href, urlTitle };
  expect(Buffer.from(JSON.stringify(original))).toEqual(Buffer.from(JSON.stringify(expected)));
  expectPush(row, path, title, message);
}

const batchFacts = {
  itemCount: 1,
  totalBytes: 1_400_000_000_000,
  pendingCount: 7,
  expiresAt: '2027-09-05T03:04:00Z', // 11:04 PM on the previous day in the delivery window's zone
  deletedCount: 2,
  reclaimedBytes: 114_000_000_000,
};
const reasons = [
  'smart_status',
  'media_errors',
  'available_spare',
  'critical_warning',
  'wear_80',
  'wear_90',
];

describe('Home Screen notification (DESIGN-057)', () => {
  it.each([
    ['batch_created', 'New Movies batch', '1 item, 1.4 TB — review it'],
    [
      'batch_leaving_soon',
      'Movies batch is Leaving Soon',
      'Leaves Sep 4 — 7 items still slated; save window open until then',
    ],
    [
      'batch_leaving_soon_reminder',
      'Movies batch leaves Sep 4',
      'Last chance — 7 items still slated. Save the ones you want before it sweeps.',
    ],
    [
      'batch_final_warning',
      'Last call — Movies batch',
      'Last call: the Movies batch closes at 11:04 PM — 7 items still slated. Save anything you want to keep.',
    ],
    ['batch_swept', 'Movies batch swept', 'Deleted 2 items, freed 114 GB.'],
  ] as const)('%s preserves Pushover bytes and opens each current tab', (event, title, message) => {
    for (const mediaKind of ['movie', 'tv'] as const) {
      const row = fixture(event, { ...batchFacts, mediaKind });
      const label = mediaKind === 'movie' ? 'Movies' : 'TV';
      expectSharedText(
        row,
        '/trash?tab=' + label.toLowerCase(),
        title.replace('Movies', label),
        message.replace('Movies', label),
        'Open Trash',
      );
    }
    const missing = fixture(event);
    expect(encodeHomeScreenPush(missing, TZ)).toBeNull();
    expect(renderOutboxMessage(missing, TZ)?.url).toMatch(/\/trash\?tab=tv$/);
    expect(encodeHomeScreenPush(fixture(event, { mediaKind: 'tv&other' }), TZ)).toBeNull();
  });

  it.each([
    [
      'smart_degraded',
      '⚠️ Drive health: Disk 7 (Sample)',
      'Critical SMART change — SMART status FAILED, media errors climbing, available spare crossed its threshold, a new critical-warning bit, wear crossed 80%, wear crossed 90%. Check the Hardware tab.',
    ],
    ['smart_recovered', 'Drive recovered: Disk 7 (Sample)', 'SMART health is back to passing.'],
  ] as const)('%s preserves Pushover bytes and opens Hardware', (event, title, message) => {
    const row = fixture(event, {
      label: 'Disk 7',
      pool: 'Sample',
      reasons: event === 'smart_degraded' ? reasons : ['recovered'],
    });
    expectSharedText(row, '/metrics?tab=hardware', title, message, 'Open Hardware metrics');
  });

  it('matches the ticket URL without copying any Pushover ticket details', () => {
    const row = fixture('ticket_created', { ticketId: TICKET });
    const path = `/bulletin/ticket/${TICKET}`;
    expectSameDestination(row, path);
    expectPush(row, path, 'New Helpdesk ticket', 'Open Helpdesk.');
  });

  it('fits the longest batch reminders and large counts and byte totals in the envelope', () => {
    const max = Number.MAX_SAFE_INTEGER;
    for (const event of [
      'batch_created',
      'batch_leaving_soon',
      'batch_leaving_soon_reminder',
      'batch_final_warning',
      'batch_swept',
    ] as const) {
      const row = fixture(event, {
        mediaKind: 'movie',
        itemCount: max,
        pendingCount: max,
        deletedCount: max,
        totalBytes: max,
        reclaimedBytes: max,
        expiresAt: '2027-09-30T03:59:00Z',
      });
      const json = encodeHomeScreenPush(row, TZ);
      expect(json).toContain(String(max));
      expect(Buffer.byteLength(json!)).toBeLessThanOrEqual(1024);
    }
  });

  it('counts UTF-8 and JSON escapes with all SMART reasons, accepting 1024 bytes and refusing 1025', () => {
    const drive = (label: string) =>
      fixture('smart_degraded', { label, pool: '💾'.repeat(48), reasons });
    const escaped = '\n"'.repeat(48);
    const used = Buffer.byteLength(encodeHomeScreenPush(drive(escaped), TZ)!);
    const label = escaped + 'x'.repeat(1024 - used);
    expect(Buffer.byteLength(encodeHomeScreenPush(drive(label), TZ)!)).toBe(1024);
    expect(encodeHomeScreenPush(drive(label + 'x'), TZ)).toBeNull();
    expect(renderOutboxMessage(drive(label + 'x'), TZ)?.title).toContain(label + 'x');
  });

  it.each([
    undefined,
    null,
    123,
    '',
    '//host',
    '..',
    'a/b',
    'a\\b',
    '%2f',
    '%252F',
    `${TICKET}%2Fextra`,
    `${TICKET}?tab=feed`,
    `${TICKET}#fragment`,
    `${TICKET}\r`,
    `${TICKET}\n`,
    `\r\n${TICKET}`,
    ` ${TICKET}`,
    TICKET + 'x'.repeat(4096),
  ])('falls back to Bulletin for an invalid ticket id (case %#)', (ticketId) => {
    expectPush(
      fixture('ticket_created', { ticketId }),
      '/bulletin',
      'New Helpdesk ticket',
      'Open Helpdesk.',
    );
  });

  it.each([
    'mam_gate_paused',
    'mam_gate_resumed',
    'mam_gate_stuck',
    'activity_import_failed',
    'ticket_replied',
    'ticket_status_changed',
    'activity_failure_digest',
    'unknown_future_event' as NotifyOutboxEventType,
  ] as const)('omits %s even with otherwise usable facts', (event) => {
    const row = fixture(event, { mediaKind: 'tv', ticketId: TICKET });
    expect(renderHomeScreenNotification(row, TZ)).toBeNull();
    expect(encodeHomeScreenPush(row, TZ)).toBeNull();
  });

  it('ignores all email rows, including the second copy of a new ticket', () => {
    for (const event of NOTIFY_OUTBOX_EVENT_TYPES) {
      const row = fixture(event, { mediaKind: 'movie', ticketId: TICKET });
      expect(encodeHomeScreenPush({ ...row, channel: 'email' }, TZ)).toBeNull();
    }
  });
});
