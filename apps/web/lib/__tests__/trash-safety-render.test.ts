// DESIGN-010 D-04 (amended 2026-12-29): admins always see the Maintainerr banner; everyone else sees it only when
// something is wrong, in plain words.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SafetyBanner, type SafetyStatus } from '../../components/trash-safety';

const SAFE: SafetyStatus = {
  safe: true,
  reachable: true,
  version: '3.17.0',
  integrations: { plex: true, tautulli: true },
  armedRules: 1,
  activeCollections: 2,
};
const render = (
  audience: 'admin' | 'viewer',
  status: SafetyStatus | undefined,
  rest: { loading?: boolean; failed?: boolean } = {},
) =>
  renderToStaticMarkup(
    createElement(SafetyBanner, { audience, status, loading: false, failed: false, ...rest }),
  );
const state = (html: string) => /data-state="(\w+)"/.exec(html)?.[1];

describe('SafetyBanner for a viewer', () => {
  it('shows nothing while all is well, and nothing while checking', () => {
    expect(render('viewer', SAFE)).toBe('');
    expect(render('viewer', undefined, { loading: true })).toBe('');
  });

  it.each([
    ['unreachable', { ...SAFE, reachable: false }, 'down'],
    ['failed read', undefined, 'down'],
    ['a dropped integration', { ...SAFE, safe: false, integrations: { tautulli: false } }, 'warn'],
    [
      'the auto-delete safeguard',
      { ...SAFE, safe: false, agingViolations: ['Movies pool: 3 days'] },
      'warn',
    ],
    ['a paused sweep', { ...SAFE, sweepPause: 'gate' as const }, 'warn'],
  ])('shows a problem without app names: %s', (_name, status, expected) => {
    const html = render('viewer', status, { failed: status === undefined });
    expect(state(html)).toBe(expected);
    expect(html).not.toMatch(/Maintainerr|Tautulli|pool|rule|expedite/i);
  });

  it('says what still works', () => {
    expect(render('viewer', { ...SAFE, reachable: false })).toContain(
      'nothing can be saved or deleted',
    );
    expect(render('viewer', { ...SAFE, safe: false })).toContain('You can still save titles');
  });
});

describe('SafetyBanner for an admin', () => {
  it('keeps every state, with the detail', () => {
    expect(state(render('admin', undefined, { loading: true }))).toBe('loading');
    const safe = render('admin', SAFE);
    expect(state(safe)).toBe('safe');
    expect(safe).toContain('Maintainerr connected');
    expect(safe).toContain('1 rule armed');
    expect(render('admin', { ...SAFE, safe: false, integrations: { tautulli: false } })).toContain(
      'Tautulli not connected',
    );
  });
});
