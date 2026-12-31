// DESIGN-005 D-26 — what a member's answer holds of a stored record. The filter sits here, in the answer: the stored
// data stays whole, because Fix completion, the Release Block and storage reports read it.
import { isRequesterTag } from '@hnet/domain';

/** An absolute path, or a relative one that ends in a file. "AC/DC - Live" is a name, not a path. */
const IS_PATH = /^(?:\/|\\\\|[a-z]:[\\/])|[\\/].*\.(?=[a-z0-9]*[a-z])[a-z0-9]{2,4}$/i;

const fileName = (title: string) => (IS_PATH.test(title) ? (title.split(/[\\/]+/).filter(Boolean).at(-1) ?? '') : title);

/**
 * The fields of an event the title page shows, by name, so a field nobody listed here is never sent: the release or file
 * name, and why a Fix failed. `message` only from our own `fix_failed`, whose writers all take it from the fixed
 * sentences in `episode-fix-search.ts`.
 */
export function memberEventPayload(event: { eventType: string; source: string; payload: Record<string, unknown> }): Record<string, unknown> {
  const { sourceTitle, message } = event.payload;
  const name = typeof sourceTitle === 'string' ? fileName(sourceTitle) : '';
  return {
    ...(name !== '' ? { sourceTitle: name } : {}),
    ...(event.eventType === 'fix_failed' && event.source === 'app' && typeof message === 'string' ? { message } : {}),
  };
}

/** The *arr tags without the ones that stand for a person (`<Seerr id>-<name>`). */
export const memberTags = (tags: readonly string[]): string[] => tags.filter((tag) => !isRequesterTag(tag));
