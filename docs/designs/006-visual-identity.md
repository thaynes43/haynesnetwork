# DESIGN-006: Visual identity — mark, type, shape language

- **Status:** Accepted
- **Last updated:** 2026-12-29 (D-04: text contrast is a tested rule). Prior: 2026-07-04
- **Satisfies:** PRD-001 R-60, R-61 (rebrand-as-data stays true); governed by ADR-005 (the theming MECHANISM is untouched: tokens, `data-theme`, ThemeProvider, layout primitives, hex guard). Partially supersedes DESIGN-004 D-01 (structural token values), D-06 (tile grid), D-07/D-08 (tile shape, brand mark) — noted inline there.

## Overview

Owner feedback on the staging screenshots (2026-07-03): the shipped look was
"too much of a rip off of demo-console — colors are good but the squares make
it look clearly like a copy of my other app". This design gives haynesnetwork
its **own identity** while keeping the donor's proven palette _values_ and the
entire ADR-005 mechanism:

- **Kept:** every token name, both theme palettes (accent `#78be20`, all
  surface/text/status hex values), ThemeProvider + pre-hydration script, layout
  primitives, focus-visible/reduced-motion rules, admin table→card transform,
  page structure and routes, the hex-lint guard.
- **Changed:** the brand mark, the typeface, and the shape language (radii,
  tile geometry, button/chrome styling) — i.e. everything that made it _look
  like_ demo-console rather than _work like_ it.

## Detailed design

### D-01 — Brand mark: hub-and-spoke network glyph

The donor four-square placeholder (DESIGN-004 Q-01) is replaced by an original
mark: a **ringed central hub with three connected satellite nodes** — the
front door and the three Plex servers it fronts (k8plex, plexops, legacy
haynestower). Implementation rules:

- One component, `apps/web/components/brand-mark.tsx`, used by both the TopBar
  and `/login` — the mark is never redrawn inline anywhere else.
- Single `currentColor` SVG on a 32-grid (ADR-005 icon convention): it themes
  through the token seam and needs no per-theme assets.
- Sized by CSS: 28px in the topbar (`.brand__mark`), 64px hero on the login
  card (`.login-brand .brand__mark`); silhouette stays legible at 20px.
- The wordmark remains the `--brand-name` token rendered via CSS `content`
  (DESIGN-004 D-08) — a rebrand is still a `tokens.css` edit (R-61).

### D-02 — Typeface: Outfit (variable, self-hosted)

- **Font:** [Outfit](https://github.com/Outfitio/Outfit-Fonts), SIL OFL 1.1 —
  a geometric sans whose circular forms echo the node-and-ring mark.
- **Vendored, never fetched:** `apps/web/fonts/Outfit-Variable.woff2` (45 KB,
  wght 100–900, converted from the variable TTF in google/fonts `ofl/outfit`)
  plus `apps/web/fonts/OFL.txt`. No external font requests (CSP posture).
- **Wiring:** `next/font/local` in the root layout exposes the family as the
  `--font-outfit` CSS variable (class on `<html>`); `tokens.css` consumes it:
  `--font: var(--font-outfit, 'Outfit'), 'Segoe UI', system-ui, …` — so type
  remains a token concern and degrades to the system stack anywhere the Next
  variable isn't present (unit tests, future non-Next consumers).

### D-03 — Shape language (tokens.css + app.css only)

The geometry that separates haynesnetwork from the donor's square-tile console
look. All of it lives in token values and `app.css` — no markup changes, no
new tokens, hex guard untouched:

| Rule                   | Value                                                                                                                                                                                                                                                                |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Base radius `--radius` | 16px (was 10px); `--radius-sm` 10px (was 7px)                                                                                                                                                                                                                        |
| App tiles              | **Horizontal cards**: icon in a tinted circular well (`color-mix(accent 14%, transparent)`) left, name + description right, `↗` on the far edge; `calc(var(--radius) + 2px)` corners; min 76px tall; grid `minmax(280px, 1fr)` (was square-ish `minmax(160px, 1fr)`) |
| Tile markup bridge     | `.tile__top { display: contents }` lifts the existing DESIGN-004 D-07 markup into the card grid — DOM unchanged, selectors (`.tile`, `.tile__name`, …) stable for the e2e suite                                                                                      |
| Tile hover             | subtle accent ring (`box-shadow: 0 0 0 3px color-mix(accent 22%, transparent)`) + 1px lift                                                                                                                                                                           |
| Card surfaces          | barely-there brand gradient: `linear-gradient(155deg, color-mix(surface 97%, accent), surface 65%)` on `.card` and `.tile`                                                                                                                                           |
| Topbar buttons         | **ghost** — no bordered circles; transparent, 12px-radius hover fill (`surface-2`); user-menu trigger likewise (avatar disc is the anchor); hit areas stay ≥44px                                                                                                     |
| Buttons                | pills (`border-radius: 999px`), primary keeps accent fill                                                                                                                                                                                                            |
| Login card             | 400px, 32px padding, brand stacked (64px mark over 22px wordmark), pill sign-in button                                                                                                                                                                               |

### D-04 — Contrast notes (both themes checked at 390×844 and 1920×1080)

- The 2–3% accent tint on card surfaces does not measurably move text
  contrast in either theme.
- Dark theme: accent-on-tinted-well ≈ 6.4:1 — fine.
- Light theme: pure accent `#78be20` on the near-white tinted well is ~2.3:1,
  so `app.css` deepens light-theme tile icons to
  `color-mix(accent 62%, text)` (~3:1, visibly crisper). The topbar/login
  brand mark intentionally stays pure accent in both themes — it is the one
  full-strength brand-color moment, and the adjacent wordmark carries the
  name.

**Amendment 2026-12-29 (site usability, OP1559): readable text is a rule with a test.** The notes above only looked at
icons. Measured in the light theme, muted text was 2.4:1 on the page and 2.6:1 on a card, green text was 2.3:1 on white,
and the "62% toward text" mix used for some green text reached only 3.5:1. WCAG AA asks for 4.5:1 for normal-size text.

- **`--color-accent-text` is green used as text** (links, chips, badges, active controls, the current page): `#426d0e` in
  light, the brand green in dark. `--color-accent` stays `#78be20` in both themes for fills, borders, focus rings and the
  brand mark. The light-only 62% mixes are gone; every one of those places uses the token.
- **`--color-text-muted` in light is `#686d73`** (was `#9aa0a6`), as light as the raised surface allows at 4.5:1 with a
  small margin, so it still looks muted: 1.41:1 against normal text. Dark is unchanged (2.07:1).
- **`--color-text-muted-on-tint` is muted text on a colored wash** (gray badges, a chosen ticket category, a selected
  row): `#5c6167` in light, plain muted in dark. One rule in `app.css` and one in `filters.css` list those places and
  swap the token for everything inside them.
- **A plain link has one default color, `--color-accent-text`**, in every state, instead of the browser's blue and purple.
  `app.css` sets it with `:where(a[href])`, which any class or context rule outweighs, so links that look like buttons,
  chips, tabs, cards or nav are unchanged. The test checks it on every surface and in the red, teal and amber boxes.
- A chip that takes one `--x-tone` for border, wash and text carries an `--x-text` beside it when the tone is green or
  muted gray.

| Pair | Before | After |
| --- | --- | --- |
| Light: muted text on page / card / raised surface | 2.39 / 2.64 / 2.33 | 4.73 / 5.22 / 4.60 |
| Light: gray badge (14% wash) on page / card / raised surface | 2.15 / 2.35 / 2.10 | 4.69 / 5.14 / 4.57 |
| Light: green text on page / card / raised surface | 2.07 / 2.29 / 2.02 | 5.56 / 6.13 / 5.40 |
| Light: green text on its own 14% wash, on a card | 2.05 | 5.49 |
| Dark: muted text on page / card / raised surface | 9.21 / 8.15 / 7.41 | unchanged |
| Dark: green text on page / card / raised surface | 9.18 / 8.13 / 7.39 | unchanged |

`packages/ui/__tests__/contrast.test.ts` computes these from `tokens.css` for both themes: text, muted and green text on
every surface, on the green, gray and amber washes, and in the gray badge on every surface. It also fails when a rule in
`app.css` or `filters.css` colors text with the fill green, when a chip tone lacks its text color, when muted text is put
on a wash without the darker gray, and when muted and normal text become hard to tell apart. **Not covered yet:** the status colors used as text in light. Amber is 3.7:1 and teal 4.1:1 on
a card, and red passes on a card but not on its own wash.

### D-05 — What this design explicitly does NOT touch

Token names and the token contract, ThemeProvider/pre-hydration script,
layout primitives, page structure and routes, admin table→card behavior,
focus-visible and reduced-motion rules, the app-icon registry (`ICON_KEYS`
glyphs are unchanged — only their presentation well is new).

## Alternatives considered

- **New palette too:** rejected — owner explicitly kept the colors ("colors
  are good"); identity had to come from mark/type/shape.
- **Mark candidates:** solid-hub molecule (too generic), stroked satellites
  (spokes read as entering open rings) — the ringed hub won on distinctive
  silhouette at 28px and non-resemblance to both the four squares and the
  stock "share" glyph.
- **Font candidates:** Outfit vs Sora. Outfit chosen: rounder geometry matches
  the mark, smaller file, wider optical range for the wordmark weight. Both
  OFL; either works via the same `--font-outfit` seam.
- **Google Fonts CDN:** rejected — external fetch (CSP, privacy); vendored
  woff2 is 45 KB.
- **Vertical tiles with bigger radii only:** rejected — still read as
  demo-console's squares in the side-by-side; the horizontal-card geometry is
  the visible break.

## Test strategy

- Existing suites prove the restyle regressed nothing: token contract (names
  unchanged), `pnpm lint:css` (no hex escaped tokens.css), full Playwright
  e2e including the AC-10 resize matrix (38/38 — selectors survived because
  the tile DOM is unchanged).
- Visual proof for owner approval: `identity-screenshots/` (gitignored) —
  login/dashboard/admin × 390×844/1920×1080 × dark/light, captured against
  the `dev:local` stack with the stub-OIDC admin persona.

## Open questions

| ID   | Question                                                                                                                                                         | Resolution |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| Q-01 | Does the owner approve this identity from the screenshot set (PR blocks on this)?                                                                                | **Resolved:** owner approved the identity; it shipped in 0.3.0/0.3.1 and `apps/web/app/app.css` records the owner ruling (2026-07-04). |
| Q-02 | Should the generic app icon (four rounded squares, `packages/ui/src/icons`) be redrawn to match the new identity? It only appears for unknown catalog icon keys. | **Resolved:** no redraw — the generic fallback icon is kept as-is; all seeded catalog entries carry explicit icon keys, so it is not user-visible in practice. |
