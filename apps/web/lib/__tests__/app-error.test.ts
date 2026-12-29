import { describe, expect, it } from 'vitest';
import { appCodeOf, canTryAgain, copyInQueue, describeGuideError, describeMutationError } from '../app-error';
import { expediteErrorAction } from '../trash';

describe('appCode error surfacing (DESIGN-003 D-13)', () => {
  it('reads the appCode the errorFormatter attaches', () => {
    expect(appCodeOf({ data: { appCode: 'ROLE_NAME_CONFLICT' } })).toBe('ROLE_NAME_CONFLICT');
    expect(appCodeOf({ data: {} })).toBeUndefined();
    expect(appCodeOf({ data: null })).toBeUndefined();
    expect(appCodeOf(null)).toBeUndefined();
    expect(appCodeOf('boom')).toBeUndefined();
  });

  it('maps known appCodes to friendly copy', () => {
    expect(
      describeMutationError({ message: 'raw', data: { appCode: 'CATALOG_URL_INVALID' } }),
    ).toMatch(/example\.com/);
    expect(
      describeMutationError({ message: 'raw', data: { appCode: 'ROLE_NAME_CONFLICT' } }),
    ).toMatch(/already exists/);
    expect(describeMutationError({ message: 'raw', data: { appCode: 'ROLE_IMMUTABLE' } })).toMatch(
      /system role/i,
    );
    expect(describeMutationError({ message: 'raw', data: { appCode: 'LAST_ADMIN' } })).toMatch(
      /last Admin/i,
    );
    expect(
      describeMutationError({ message: 'raw', data: { appCode: 'REORDER_SET_MISMATCH' } }),
    ).toMatch(/refresh/);
  });

  it('D-25bu: Expedite`s *arr-down refusal shows the D-25av sentence, never the Fix copy', () => {
    const err = {
      message: 'Radarr or Sonarr did not answer, so nothing was deleted. Try again when the media apps respond normally.',
      data: { appCode: 'RELEASE_BLOCK_ARR_UNAVAILABLE' },
    };
    const shown = expediteErrorAction(appCodeOf(err), describeMutationError(err));
    expect(shown).toEqual({
      invalidate: true,
      stale: false,
      message:
        'Radarr or Sonarr did not answer, so nothing was deleted. Try again when the media apps respond normally.',
    });
    expect(shown.message).not.toMatch(/recorded as failed|—/);
  });

  it('D-25cc: a held web delete says so and that nothing was deleted', () => {
    const err = { message: 'x', data: { appCode: 'TRASH_WEB_DELETES_HELD' } };
    const shown = expediteErrorAction(appCodeOf(err), describeMutationError(err));
    expect(shown.message).toBe(
      'Deleting from Trash is on hold while watchlist protection is being verified. Nothing was deleted.',
    );
    expect(shown.message).not.toMatch(/—/);
  });

  it('OP1559: an upstream failure says it was recorded only when it was', () => {
    const upstream = { message: 'GET http://sonarr.test/api/v3/queue → HTTP 500', data: { appCode: 'ARR_UPSTREAM_UNAVAILABLE' } };
    const recorded = { message: 'POST /api/v3/history/failed/77 → HTTP 500', data: { appCode: 'FIX_RECORDED_FAILED' } };
    expect(describeMutationError(upstream)).toBe('The media manager did not respond. Try again in a little while.');
    expect(describeMutationError(recorded)).toMatch(/recorded as failed/);
    expect(describeMutationError(recorded)).not.toMatch(/api|http|77/i);
  });

  it('OP1559: an open fix is described without pointing at a status that is not there', () => {
    const open = { message: 'A fix that covers this episode is already open.', data: { appCode: 'FIX_ALREADY_OPEN' } };
    expect(describeMutationError(open)).toBe('A fix or repair that covers this, or part of it, is already open, so nothing was changed.');
  });

  it('OP1559: the guides never show an internal id or an API path', () => {
    const notFound = { message: 'sonarr episode 5012 not found on live item 88', data: { code: 'NOT_FOUND' } };
    expect(describeGuideError(notFound)).toBe('This is no longer in the media manager. Reload the page to see what is there now.');
    const raw = { message: 'GET http://sonarr.test/api/v3/episode → HTTP 500', data: { code: 'INTERNAL_SERVER_ERROR' } };
    expect(describeGuideError(raw)).toBe('Something went wrong. Try again in a little while.');
    expect(describeGuideError(null)).toBe('Something went wrong. Try again in a little while.');
    const refused = { message: 'A new copy of this episode is already on its way, so nothing was changed.', data: { appCode: 'FIX_REFUSED' } };
    expect(describeGuideError(refused)).toBe(refused.message);
  });

  it('OP1559 M3: a refusal over a copy in the queue is told apart from a failure, and a stopped one from a moving one', () => {
    expect(copyInQueue({ data: { appCode: 'FIX_REFUSED', refusal: 'download_stopped' } })).toBe('download_stopped');
    expect(copyInQueue({ data: { appCode: 'FIX_REFUSED', refusal: 'on_its_way' } })).toBe('on_its_way');
    expect(copyInQueue({ data: { appCode: 'FIX_REFUSED', refusal: 'being_repaired' } })).toBe('being_repaired');
    expect(copyInQueue({ data: { appCode: 'FIX_REFUSED', refusal: 'no_safe_replacement' } })).toBeNull();
    expect(copyInQueue({ data: { appCode: 'FIX_REFUSED' } })).toBeNull();
    expect(copyInQueue(null)).toBeNull();
  });

  it('OP1559: "Try again" is offered only where it can work', () => {
    for (const appCode of ['FIX_ALREADY_OPEN', 'FIX_RATE_LIMIT_EXCEEDED', 'FIX_REFUSED', 'LEDGER_ITEM_TOMBSTONED']) {
      expect(canTryAgain({ data: { appCode } })).toBe(false);
    }
    expect(canTryAgain({ data: { code: 'NOT_FOUND' } })).toBe(false);
    expect(canTryAgain({ data: { appCode: 'ARR_UPSTREAM_UNAVAILABLE', code: 'BAD_GATEWAY' } })).toBe(true);
    expect(canTryAgain({ message: 'network' })).toBe(true);
  });

  it('falls back to the message, then to generic copy', () => {
    expect(describeMutationError({ message: 'NOT_FOUND: no such tag' })).toBe(
      'NOT_FOUND: no such tag',
    );
    expect(describeMutationError({ message: '', data: { appCode: 'UNKNOWN_CODE' } })).toBe(
      'Something went wrong. Try again.',
    );
    expect(describeMutationError(undefined)).toBe('Something went wrong. Try again.');
  });
});
