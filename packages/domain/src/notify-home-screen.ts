// DESIGN-057 D-01. Fixture only. No sender, request context or dependency on the drainer.
import type { NotificationOutboxRow } from '@hnet/db';

type OutboxRow = Pick<NotificationOutboxRow, 'channel' | 'eventType' | 'payload'>;
type HomeScreenNotification = { title: string; body: string; navigate: string };

// Stand in for the one server-owned HTTPS origin until installation is approved.
const APP_ORIGIN = 'https://app.invalid';
const TICKET_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function notification(body: string, path: string): HomeScreenNotification {
  return { title: 'haynesnetwork', body, navigate: APP_ORIGIN + path };
}

// A new enum member needs a decision. A newer writer's unknown row yields nothing.
function unknownEvent(_type: never): null {
  return null;
}

export function renderHomeScreenNotification(row: OutboxRow): HomeScreenNotification | null {
  // A new ticket also has an email row. Only the Pushover event is a candidate.
  if (row.channel !== 'pushover') return null;

  switch (row.eventType) {
    case 'batch_created':
    case 'batch_leaving_soon':
    case 'batch_leaving_soon_reminder':
    case 'batch_final_warning':
    case 'batch_swept':
      if (row.payload?.mediaKind === 'movie') {
        return notification('Open Movies in Trash.', '/trash?tab=movies');
      }
      if (row.payload?.mediaKind === 'tv') {
        return notification('Open TV in Trash.', '/trash?tab=tv');
      }
      return null;
    case 'smart_degraded':
    case 'smart_recovered':
      return notification('Open Hardware in Metrics.', '/metrics?tab=hardware');
    case 'ticket_created': {
      const id = row.payload?.ticketId;
      const path =
        typeof id === 'string' && TICKET_ID.test(id) ? `/bulletin/ticket/${id}` : '/bulletin';
      return notification('Open Helpdesk.', path);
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
export function encodeHomeScreenPush(row: OutboxRow): string | null {
  const notification = renderHomeScreenNotification(row);
  return notification && JSON.stringify({ web_push: 8030, notification });
}
