// DESIGN-057 D-01. Fixture only. No sender, request context or dependency on the drainer.
import type { NotificationOutboxRow } from '@hnet/db';
import { renderAlertText } from './notify-alert-text';

type OutboxRow = Pick<NotificationOutboxRow, 'channel' | 'eventType' | 'payload'>;
type HomeScreenNotification = { title: string; body: string; navigate: string };

// Stand in for the one server-owned HTTPS origin until installation is approved.
const APP_ORIGIN = 'https://app.invalid';
const TICKET_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// A new enum member needs a decision. A newer writer's unknown row yields nothing.
function unknownEvent(_type: never): null {
  return null;
}

export function renderHomeScreenNotification(
  row: OutboxRow,
  tz: string,
): HomeScreenNotification | null {
  // A new ticket also has an email row. Only the Pushover event is a candidate.
  if (row.channel !== 'pushover') return null;

  switch (row.eventType) {
    case 'batch_created':
    case 'batch_leaving_soon':
    case 'batch_leaving_soon_reminder':
    case 'batch_final_warning':
    case 'batch_swept': {
      const kind = row.payload?.mediaKind;
      if (kind !== 'movie' && kind !== 'tv') return null;
      const { title, message } = renderAlertText(row.eventType, row.payload, tz);
      const path = kind === 'movie' ? '/trash?tab=movies' : '/trash?tab=tv';
      return { title, body: message, navigate: APP_ORIGIN + path };
    }
    case 'smart_degraded':
    case 'smart_recovered': {
      const { title, message } = renderAlertText(row.eventType, row.payload ?? {}, tz);
      return { title, body: message, navigate: APP_ORIGIN + '/metrics?tab=hardware' };
    }
    case 'ticket_created': {
      const id = row.payload?.ticketId;
      const path =
        typeof id === 'string' && TICKET_ID.test(id) ? `/bulletin/ticket/${id}` : '/bulletin';
      return { title: 'New Helpdesk ticket', body: 'Open Helpdesk.', navigate: APP_ORIGIN + path };
    }
    case 'mam_gate_paused':
    case 'mam_gate_resumed':
    case 'mam_gate_stuck':
    case 'ticket_replied':
    case 'ticket_status_changed':
    case 'activity_failure_digest':
    case 'activity_import_failed':
      return null;
    default:
      return unknownEvent(row.eventType);
  }
}

/** Encode only a server-rendered notification. Callers cannot provide a navigation URL. */
export function encodeHomeScreenPush(row: OutboxRow, tz: string): string | null {
  const notification = renderHomeScreenNotification(row, tz);
  if (!notification) return null;
  const json = JSON.stringify({ web_push: 8030, notification });
  return new TextEncoder().encode(json).byteLength <= 1024 ? json : null;
}
