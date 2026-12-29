// DESIGN-006 D-04: readable text in both themes. The contrast is computed from tokens.css (WCAG 2.x relative
// luminance), so changing a token to something too faint fails here instead of on somebody's phone.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { THEMES } from '../src/theme/tokenContract';
import { cascadeFor, resolve } from './tokens-css';

/** WCAG AA for normal-size text. Most muted text here is 12 to 14 px, so the large-text allowance never applies. */
const AA_TEXT = 4.5;

type Rgb = [number, number, number];

function channel(v: number): number {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
function luminance([r, g, b]: Rgb): number {
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}
function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
/** `color-mix(in srgb, tint pct%, transparent)` painted over a surface. */
function tinted(tint: Rgb, surface: Rgb, pct: number): Rgb {
  return surface.map((s, i) => (tint[i]! * pct + s * (100 - pct)) / 100) as Rgb;
}

function tokenReader(theme: string) {
  const cascade = cascadeFor(theme);
  return (name: string): Rgb => {
    const value = resolve(cascade.get(name), cascade);
    const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(value);
    if (hex === null) throw new Error(`${name} in ${theme} is not a #rrggbb color: "${value}"`);
    return [hex[1], hex[2], hex[3]].map((h) => parseInt(h!, 16)) as Rgb;
  };
}

const SURFACES = ['--color-bg', '--color-surface', '--color-surface-2', '--color-topbar'];
const TEXT = ['--color-text', '--color-text-muted', '--color-accent-text'];

describe.each(THEMES.map((t) => [t] as const))('%s: text contrast', (theme) => {
  const token = tokenReader(theme);

  it.each(TEXT.flatMap((text) => SURFACES.map((surface) => [text, surface] as const)))(
    '%s on %s is at least 4.5:1',
    (text, surface) => {
      expect(contrast(token(text), token(surface))).toBeGreaterThanOrEqual(AA_TEXT);
    },
  );

  // Chips, tags and the current top bar entry: green text over a wash of the same green.
  it.each(SURFACES.flatMap((surface) => [12, 14, 16, 18].map((pct) => [surface, pct] as const)))(
    'green and gray text over the green wash on %s at %i percent is at least 4.5:1',
    (surface, pct) => {
      const wash = tinted(token('--color-accent'), token(surface), pct);
      expect(contrast(token('--color-accent-text'), wash)).toBeGreaterThanOrEqual(AA_TEXT);
      expect(contrast(token('--color-text-muted'), wash)).toBeGreaterThanOrEqual(AA_TEXT);
    },
  );

  // The gray badge: muted text over a wash of itself, on a page or a card.
  it.each(['--color-bg', '--color-surface'])(
    'the gray badge on %s is at least 4.5:1',
    (surface) => {
      const muted = token('--color-text-muted');
      expect(contrast(muted, tinted(muted, token(surface), 14))).toBeGreaterThanOrEqual(AA_TEXT);
    },
  );

  it('text on a filled green button is at least 4.5:1', () => {
    expect(
      contrast(token('--color-accent-contrast'), token('--color-accent')),
    ).toBeGreaterThanOrEqual(AA_TEXT);
  });
});

describe('green text uses the text-safe green', () => {
  const read = (path: string) =>
    readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8').replace(
      /\/\*[\s\S]*?\*\//g,
      '',
    );
  // The brand mark is a picture, not text, and is meant to be the full-strength green (DESIGN-006 D-04).
  const ALLOWED = ['.brand__mark'];

  it.each([['../../../apps/web/app/app.css'], ['../src/filters/filters.css']])(
    '%s never sets text to the bright fill green',
    (path) => {
      const offenders: string[] = [];
      for (const [, selector, body] of read(path).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const name = (selector ?? '').trim();
        if (ALLOWED.includes(name)) continue;
        if (/(?:^|[;\s])color:\s*var\((?:--[\w-]+,\s*var\()?--color-accent\)/.test(body ?? ''))
          offenders.push(name);
        // The old light-theme workaround, green mixed toward the text color, only reached 3.5:1.
        if (
          /(?:^|[;\s])color:\s*color-mix\([^;]*--color-accent\)[^;]*--color-text\)/.test(body ?? '')
        ) {
          offenders.push(name);
        }
      }
      expect(offenders).toEqual([]);
    },
  );

  // Chips that take one `--x-tone` for border, wash and text need a text partner when the tone is the fill green.
  it('a tone that is the bright green never colors text on its own', () => {
    const css = read('../../../apps/web/app/app.css');
    const green = new Set(
      [...css.matchAll(/(--[\w-]+-tone):\s*var\(--color-accent\)/g)].map((m) => m[1]),
    );
    const asText = [...css.matchAll(/(?:^|[;\s{])color:\s*var\((--[\w-]+-tone)\)/g)].map(
      (m) => m[1],
    );
    expect(asText.filter((tone) => green.has(tone))).toEqual([]);
  });
});
