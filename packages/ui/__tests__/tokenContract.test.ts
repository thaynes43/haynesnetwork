// Token contract test (ADR-005 C-01, DESIGN-004 test strategy): every shipped
// theme must define every REQUIRED_TOKEN — a missing token fails here, a rogue
// hex fails `pnpm lint:css`. The donor proved this with jsdom-rendered
// components; this workspace has no DOM package installed, so the same
// contract is proven by parsing tokens.css directly and backing the
// `getComputedStyle` global that `missingTokens()` consumes with the parsed
// cascade (theme block over :root, `var()` references resolved like a browser
// would — an unresolvable var() reads as empty, exactly as on a real element).

import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_THEME, REQUIRED_TOKENS, THEMES, missingTokens } from '../src/theme/tokenContract';
import { cascadeFor, resolve } from './tokens-css';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('theme token contract (tokens.css × tokenContract.ts)', () => {
  it.each(THEMES.map((t) => [t] as const))('%s defines every required token', (theme) => {
    const cascade = cascadeFor(theme);
    vi.stubGlobal('getComputedStyle', () => ({
      getPropertyValue: (name: string) => resolve(cascade.get(name), cascade),
    }));
    expect(missingTokens({} as Element)).toEqual([]);
  });

  it('ships exactly the hnet themes, defaulting to dark', () => {
    expect([...THEMES]).toEqual(['hnet-dark', 'hnet-light']);
    expect(DEFAULT_THEME).toBe('hnet-dark');
    expect(REQUIRED_TOKENS.length).toBeGreaterThan(0);
  });
});
