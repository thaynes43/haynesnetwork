// DESIGN-010 D-04 (amended 2026-12-29): admins, and everybody who can open Trash settings, always see the
// Maintainerr banner; everyone else sees it only when something is wrong, in plain words.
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
  detail: 'full' | 'problems',
  status: SafetyStatus | undefined,
  rest: { loading?: boolean; failed?: boolean } = {},
) =>
  renderToStaticMarkup(
    createElement(SafetyBanner, { detail, status, loading: false, failed: false, ...rest }),
  );
const state = (html: string) => /data-state="(\w+)"/.exec(html)?.[1];

describe('SafetyBanner, problems only (a viewer on /trash)', () => {
  it('shows nothing while all is well, and nothing while checking', () => {
    expect(render('problems', SAFE)).toBe('');
    expect(render('problems', undefined, { loading: true })).toBe('');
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
    const html = render('problems', status, { failed: status === undefined });
    expect(state(html)).toBe(expected);
    expect(html).not.toMatch(/Maintainerr|Tautulli|pool|rule|expedite/i);
  });

  it('says what still works', () => {
    expect(render('problems', { ...SAFE, reachable: false })).toContain(
      'nothing can be saved or deleted',
    );
    expect(render('problems', { ...SAFE, safe: false })).toContain('You can still save titles');
  });
});

describe('SafetyBanner, full (an admin on /trash, anybody who can edit on /settings/trash)', () => {
  it('keeps every state, with the detail', () => {
    expect(state(render('full', undefined, { loading: true }))).toBe('loading');
    const safe = render('full', SAFE);
    expect(state(safe)).toBe('safe');
    expect(safe).toContain('Maintainerr connected');
    expect(safe).toContain('1 rule armed');
    expect(render('full', { ...SAFE, safe: false, integrations: { tautulli: false } })).toContain(
      'Tautulli not connected',
    );
  });
});
