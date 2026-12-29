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
/** Muted text that sits on a colored wash, where plain muted text would drop under 4.5:1. */
const ON_TINT = '--color-text-muted-on-tint';

describe.each(THEMES.map((t) => [t] as const))('%s: text contrast', (theme) => {
  const token = tokenReader(theme);

  it.each(TEXT.flatMap((text) => SURFACES.map((surface) => [text, surface] as const)))(
    '%s on %s is at least 4.5:1',
    (text, surface) => {
      expect(contrast(token(text), token(surface))).toBeGreaterThanOrEqual(AA_TEXT);
    },
  );

  // Chips, tags, chosen options and the current top bar entry: text over a wash of the brand green.
  it.each(
    SURFACES.flatMap((surface) => [6, 8, 10, 12, 14, 16, 18].map((pct) => [surface, pct] as const)),
  )(
    'green and gray text over the green wash on %s at %i percent is at least 4.5:1',
    (surface, pct) => {
      const wash = tinted(token('--color-accent'), token(surface), pct);
      expect(contrast(token('--color-accent-text'), wash)).toBeGreaterThanOrEqual(AA_TEXT);
      expect(contrast(token(ON_TINT), wash)).toBeGreaterThanOrEqual(AA_TEXT);
    },
  );

  // The gray badge: gray text over a gray wash. The raised surface counts too: badges sit on table rows and chips there.
  it.each(SURFACES)(
    'gray text over the gray and amber washes on %s is at least 4.5:1',
    (surface) => {
      for (const wash of ['--color-text-muted', ON_TINT, '--color-warning']) {
        for (const pct of [8, 10, 12, 14]) {
          if (wash === '--color-warning' && pct > 10) continue; // no amber wash under gray text is stronger
          const back = tinted(token(wash), token(surface), pct);
          expect(contrast(token(ON_TINT), back), `${wash} ${pct}%`).toBeGreaterThanOrEqual(AA_TEXT);
        }
      }
    },
  );

  // Muted text has to LOOK muted, or the hierarchy is gone.
  it('muted text is visibly lighter than normal text', () => {
    expect(contrast(token('--color-text'), token('--color-text-muted'))).toBeGreaterThanOrEqual(
      1.35,
    );
  });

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
});

// Chips take one `--x-tone` for border, wash and text. A tone of the fill green or of plain muted gray is too faint as
// text on its own wash, so the rule that sets such a tone must also set the text color, `--x-text`.
const TONE_TEXT: Record<string, string> = {
  '--color-accent': '--color-accent-text',
  '--color-text-muted': '--color-text-muted-on-tint',
};
const APP_CSS = '../../../apps/web/app/app.css';
const readCss = (path: string) =>
  readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8').replace(
    /\/\*[\s\S]*?\*\//g,
    '',
  );

function faintTones(css: string): string[] {
  const colors = [...css.matchAll(/(?:^|[;\s{])color:\s*([^;}]+)/g)].map((m) => m[1]!);
  const offenders: string[] = [];
  for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const [, name, value] of (body ?? '').matchAll(/--([\w-]+)-tone:\s*var\((--[\w-]+)\)/g)) {
      const needed = TONE_TEXT[value!];
      if (needed === undefined) continue;
      const hasPartner = colors.some((c) => c.includes(`var(--${name}-text`));
      const paintsText = hasPartner || colors.some((c) => c.includes(`var(--${name}-tone`));
      if (paintsText && !new RegExp(`--${name}-text:\\s*var\\(${needed}\\)`).test(body ?? '')) {
        offenders.push(`${(selector ?? '').trim()} (--${name}-tone)`);
      }
    }
  }
  return offenders;
}

describe('chip tones', () => {
  it('every tone that is too faint as text brings its own text color', () => {
    expect(faintTones(readCss(APP_CSS))).toEqual([]);
  });

  it.each(['--pill-text', '--uptime-text', '--feedback-text', '--pool-text'])(
    'the check above fails when %s is missing',
    (name) => {
      const css = readCss(APP_CSS);
      const without = css.replace(new RegExp(`${name}:[^;]+;`, 'g'), '');
      expect(without).not.toBe(css);
      expect(faintTones(without)).not.toEqual([]);
    },
  );
});

describe('faded text', () => {
  // Opacity fades text a second time, below what the tokens promise.
  it.each([[APP_CSS], ['../src/filters/filters.css']])('%s never fades muted text', (path) => {
    // Pictures, not text, and a disabled button (WCAG 1.4.3 exempts both).
    const exempt = ['.trash-panel__watched-icon', '.bwall-watched--muted', '.btn.danger:disabled'];
    const faded = [...readCss(path).matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(
        ([, , body]) =>
          /(?:^|[;\s])color:\s*var\(--color-text-muted\)/.test(body ?? '') &&
          /(?:^|[;\s])opacity:\s*0?\.\d/.test(body ?? ''),
      )
      .map(([, selector]) => (selector ?? '').trim());
    expect(faded.filter((name) => !exempt.includes(name))).toEqual([]);
  });
});

describe('muted text on a wash', () => {
  // A rule that paints a see-through wash behind its own muted text must use the darker gray for it.
  it.each([[APP_CSS], ['../src/filters/filters.css']])('%s uses the on-tint gray', (path) => {
    const css = readCss(path);
    const swapped = new Set<string>();
    const washed: string[] = [];
    for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const names = (selectors ?? '').split(',').map((n) => n.trim());
      if (/--color-text-muted:\s*var\(--color-text-muted-on-tint\)/.test(body ?? '')) {
        for (const n of names) swapped.add(n);
      }
      if (
        /(?:^|[;\s])color:\s*var\(--color-text-muted\)/.test(body ?? '') &&
        /background:\s*color-mix\(in srgb, var\(--(?!color-surface\))[\w-]+\) \d+%/.test(body ?? '')
      ) {
        washed.push(...names);
      }
    }
    expect(washed.filter((n) => !swapped.has(n))).toEqual([]);
  });
});

// A link with no style of its own takes the browser's blue, which is nearly unreadable in the dark theme. app.css gives
// every link one color from the tokens; `:where()` keeps it weaker than any class, so a button or a chip is unchanged.
function linkDefault(css: string): string | null {
  for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if ((selector ?? '').trim() !== ':where(a[href])') continue;
    return /(?:^|[;\s])color:\s*var\((--[\w-]+)\)/.exec(body ?? '')?.[1] ?? null;
  }
  return null;
}
/** The boxes a sentence with a link sits in: a failure, a note, a warning (app.css `.alert` and `.status-note`). */
const BOXES: ReadonlyArray<readonly [string, string]> = [
  ['.alert', '--color-danger'],
  ['.status-note', '--color-info'],
  ['.status-note--warn', '--color-warning'],
];
function washPercent(css: string, box: string, tone: string): number {
  for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if ((selector ?? '').trim() !== box) continue;
    const pct = new RegExp(
      `background:\\s*color-mix\\(in srgb, var\\(${tone}\\) (\\d+)%, transparent\\)`,
    ).exec(body ?? '');
    if (pct) return Number(pct[1]);
  }
  throw new Error(`${box} has no ${tone} wash in app.css`);
}

describe('plain links', () => {
  const css = readCss(APP_CSS);

  it('have one default color, for unvisited, visited and hovered links alike', () => {
    expect(linkDefault(css)).toBe('--color-accent-text');
    // No state brings a color of its own back.
    expect(css).not.toMatch(
      /(?:^|\})\s*(?::where\()?a(?:\[href\])?:(?:link|visited|hover|active)[^{]*\{[^}]*[;{\s]color:/,
    );
  });

  it('the check above fails when the default is missing', () => {
    const without = css.replace(/:where\(a\[href\]\)\s*\{[^}]*\}/, '');
    expect(without).not.toBe(css);
    expect(linkDefault(without)).toBeNull();
  });

  describe.each(THEMES.map((t) => [t] as const))('%s', (theme) => {
    const token = tokenReader(theme);
    const link = () => {
      const name = linkDefault(css);
      if (name === null) throw new Error('app.css gives plain links no color');
      return token(name);
    };

    it.each(SURFACES)('are at least 4.5:1 on %s, and in every box on it', (surface) => {
      expect(contrast(link(), token(surface))).toBeGreaterThanOrEqual(AA_TEXT);
      for (const [box, tone] of BOXES) {
        const back = tinted(token(tone), token(surface), washPercent(css, box, tone));
        expect(contrast(link(), back), box).toBeGreaterThanOrEqual(AA_TEXT);
      }
    });
  });
});
