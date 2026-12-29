// Reads tokens.css the way a browser would, for tests that need the real values: the theme block layered over :root,
// with `var()` references resolved. Shared by the token contract test and the contrast test.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const TOKENS_CSS = readFileSync(
  fileURLToPath(new URL('../src/theme/tokens.css', import.meta.url)),
  'utf8',
);

export type Declarations = Map<string, string>;

/** Parse `selector { decls }` blocks (tokens.css is flat, no nesting). */
function parseBlocks(css: string): Map<string, Declarations> {
  const noComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const blocks = new Map<string, Declarations>();
  for (const match of noComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = (match[1] ?? '').trim();
    const decls: Declarations = blocks.get(selector) ?? new Map();
    for (const decl of (match[2] ?? '').split(';')) {
      const colon = decl.indexOf(':');
      if (colon === -1) continue;
      decls.set(decl.slice(0, colon).trim(), decl.slice(colon + 1).trim());
    }
    blocks.set(selector, decls);
  }
  return blocks;
}

/** Resolve `var(--x)` references against the merged cascade; '' if undefined. */
export function resolve(value: string | undefined, decls: Declarations, depth = 0): string {
  if (value === undefined || depth > 10) return '';
  const ref = /^var\((--[\w-]+)\)$/.exec(value.trim());
  if (!ref) return value.trim();
  return resolve(decls.get(ref[1] ?? ''), decls, depth + 1);
}

/** The custom properties of `<html data-theme={theme}>`: the theme block over :root, as the cascade applies them. */
export function cascadeFor(theme: string): Declarations {
  const blocks = parseBlocks(TOKENS_CSS);
  const root = blocks.get(':root');
  const themed = blocks.get(`[data-theme='${theme}']`);
  if (root === undefined) throw new Error(':root structural block must exist in tokens.css');
  if (themed === undefined)
    throw new Error(`tokens.css must define a [data-theme='${theme}'] block`);
  return new Map([...root, ...themed]);
}
