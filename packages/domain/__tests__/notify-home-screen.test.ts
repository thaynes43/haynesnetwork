import { describe, expect, it } from 'vitest';
import { NOTIFY_OUTBOX_EVENT_TYPES, type NotifyOutboxEventType } from '@hnet/db/schema';
import { encodeHomeScreenPush, renderHomeScreenNotification } from '../src/notify-home-screen';

const ORIGIN = 'https://app.invalid';
const TICKET = '00000000-0000-4000-8000-000000000123';

// Anything here except the two structured selectors must stay off the lock screen and out of the URL.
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
      label: 'private drive',
      ...facts,
    },
  };
}

function expectPush(row: ReturnType<typeof fixture>, path: string, body: string) {
  const notification = { title: 'haynesnetwork', body, navigate: ORIGIN + path };
  expect(renderHomeScreenNotification(row)).toEqual(notification);
  const json = encodeHomeScreenPush(row);
  expect(json).not.toBeNull();
  const payload = JSON.parse(json!);
  expect(payload).toEqual({ web_push: 8030, notification });
  expect(new URL(payload.notification.navigate).origin).toBe(ORIGIN);
  expect(Buffer.byteLength(json!)).toBeLessThanOrEqual(1024);
}

describe('Home Screen notification (DESIGN-057)', () => {
  it.each([
    'batch_created',
    'batch_leaving_soon',
    'batch_leaving_soon_reminder',
    'batch_final_warning',
    'batch_swept',
  ] as const)('%s selects the exact current tab for each kind', (event) => {
    expectPush(
      fixture(event, { mediaKind: 'movie' }),
      '/trash?tab=movies',
      'Open Movies in Trash.',
    );
    expectPush(fixture(event, { mediaKind: 'tv' }), '/trash?tab=tv', 'Open TV in Trash.');
    expect(encodeHomeScreenPush(fixture(event))).toBeNull();
    expect(encodeHomeScreenPush(fixture(event, { mediaKind: 'tv&other' }))).toBeNull();
  });

  it.each(['smart_degraded', 'smart_recovered'] as const)('%s opens Hardware', (event) => {
    expectPush(fixture(event), '/metrics?tab=hardware', 'Open Hardware in Metrics.');
  });

  it('opens the exact ticket for a UUID', () => {
    expectPush(
      fixture('ticket_created', { ticketId: TICKET }),
      `/bulletin/ticket/${TICKET}`,
      'Open Helpdesk.',
    );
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
    expectPush(fixture('ticket_created', { ticketId }), '/bulletin', 'Open Helpdesk.');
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
    expect(renderHomeScreenNotification(row)).toBeNull();
    expect(encodeHomeScreenPush(row)).toBeNull();
  });

  it('ignores all email rows, including the second copy of a new ticket', () => {
    for (const event of NOTIFY_OUTBOX_EVENT_TYPES) {
      const row = fixture(event, { mediaKind: 'movie', ticketId: TICKET });
      expect(encodeHomeScreenPush({ ...row, channel: 'email' })).toBeNull();
    }
  });
});
