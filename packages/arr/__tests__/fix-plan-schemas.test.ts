// DESIGN-055 D-16 — the fields the one-press Fix added to shapes that older jobs read too (media info, Seerr requests, a
// command's body). A value of an unexpected kind reads as absent: it may never fail the whole read for the other jobs.
import { describe, expect, it } from 'vitest';
import { arrFileMediaInfoSchema } from '../src/schemas/release-block';
import { seerrRequestSchema } from '../src/schemas/seerr';

describe('fields the one-press Fix added to shared shapes', () => {
  it('reads odd media info as absent, and keeps the languages', () => {
    expect(arrFileMediaInfoSchema.parse({ audioLanguages: 'eng', runTime: 1272, audioStreamCount: '2', resolution: { w: 1 } })).toEqual({ audioLanguages: 'eng' });
    expect(arrFileMediaInfoSchema.parse({ runTime: '21:12', audioStreamCount: 2, resolution: '0x0' })).toEqual({ runTime: '21:12', audioStreamCount: 2, resolution: '0x0' });
  });

  it('reads odd seasons of a Seerr request as absent, and keeps the request', () => {
    const request = { id: 1, type: 'tv', status: 2, createdAt: '2026-01-01', media: { mediaType: 'tv', status: 3 }, requestedBy: { id: 1 } };
    for (const seasons of ['all', [{ seasonNumber: 'one' }], [1]]) expect(seerrRequestSchema.parse({ ...request, seasons }).seasons).toBeUndefined();
    expect(seerrRequestSchema.parse({ ...request, seasons: [{ seasonNumber: 1 }] }).seasons).toEqual([{ seasonNumber: 1 }]);
  });
});
