// ADR-046 / DESIGN-024 (PLAN-023) — env contract for the two book servers.
// URLs are non-secret config with in-cluster service-DNS defaults (verified live 2026-07-10);
// usernames default to the bootstrap admin accounts; credentials are secrets (ExternalSecret
// in-cluster from the `kavita`/`audiobookshelf` 1Password items, .env.local in dev — hard rule 7)
// and are REQUIRED: there is no credential default and values never appear in errors.
// OP1539 (DESIGN-024 D-03 amendment 2026-12-29) — Kavita 0.9.2 refuses password sign-in for everyone
// once OIDC is on, so Kavita takes an auth key (`KAVITA_API_KEY`) first; the password stays a fallback
// for a Kavita that still allows it.
import { BooksConfigError } from './errors';

export const BOOK_SERVERS = ['kavita', 'audiobookshelf'] as const;
export type BookServerName = (typeof BOOK_SERVERS)[number];

/** In-cluster service DNS defaults (verified live 2026-07-10 from the frontend namespace). */
export const KAVITA_CLUSTER_URL_DEFAULT = 'http://kavita.media.svc.cluster.local:5000';
export const AUDIOBOOKSHELF_CLUSTER_URL_DEFAULT =
  'http://audiobookshelf.media.svc.cluster.local:13378';

/** The bootstrap admin usernames the app authenticates as on the password path (OIDC does not replace this READ path). */
export const KAVITA_DEFAULT_USERNAME = 'hnetadmin';
export const AUDIOBOOKSHELF_DEFAULT_USERNAME = 'root';

/**
 * PUBLIC user-facing base URLs used to build deep links stored on each ledger row (opens in a new tab —
 * the Phase-3 OIDC train makes these live). Distinct from the in-cluster `*_URL` the sync/cover proxy
 * FETCH from: users never see the `*.svc.cluster.local` address (hard rule 3). Overridable for staging.
 */
export const KAVITA_PUBLIC_URL_DEFAULT = 'https://kavita.haynesnetwork.com';
export const AUDIOBOOKSHELF_PUBLIC_URL_DEFAULT = 'https://audiobookshelf.haynesnetwork.com';

/**
 * How the app signs in to Kavita (OP1539). `apiKey`: a Kavita auth key, sent in the `x-api-key` header
 * on every request (Kavita 0.9.2 authenticates any API call by it; no sign-in call, no token to expire,
 * the key in no URL). `password`: the pre-0.9.2 `POST /api/Account/login` JWT. When a key is configured
 * the password is not carried at all, so no code path can fall back to it.
 */
export type KavitaAuth =
  | { kind: 'apiKey'; apiKey: string }
  | { kind: 'password'; username: string; password: string };

export interface KavitaConfig {
  baseUrl: string;
  auth: KavitaAuth;
  publicUrl: string;
}

export interface AudiobookshelfConfig {
  baseUrl: string;
  username: string;
  password: string;
  publicUrl: string;
}

export interface BooksEnvConfig {
  kavita: KavitaConfig;
  audiobookshelf: AudiobookshelfConfig;
}

/**
 * OP1539 — the shape Kavita itself accepts (v0.9.2 `AuthKeyHelper.IsValidAuthKey`: 8 to 32 ASCII letters
 * and digits, or a pre-0.8.9 GUID). Checked up front so a pasted key with a stray line break or space
 * fails as config, naming the variable, instead of as a fetch error that could quote the header value.
 */
export function isKavitaAuthKeyShape(key: string): boolean {
  return (
    /^[A-Za-z0-9]{8,32}$/.test(key) ||
    /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(key)
  );
}

/**
 * Read `KAVITA_URL` + `KAVITA_API_KEY` (or `KAVITA_USERNAME`/`KAVITA_PASSWORD`) and the AUDIOBOOKSHELF_*
 * variables from `env`. URLs + usernames default. Kavita: a set `KAVITA_API_KEY` wins and the password
 * is then ignored; only a password keeps the password sign-in; neither is missing. A missing credential
 * throws a single BooksConfigError naming every absent variable (values are never echoed). Used by the
 * books-sync mode AND the web cover proxy.
 */
export function assertBooksEnv(
  env: Record<string, string | undefined> = process.env,
): BooksEnvConfig {
  const missing: string[] = [];
  const invalid: string[] = [];

  const kavitaApiKey = env.KAVITA_API_KEY?.trim() ?? '';
  const kavitaPassword = env.KAVITA_PASSWORD?.trim() ?? '';
  if (!kavitaApiKey && !kavitaPassword) missing.push('KAVITA_API_KEY (or KAVITA_PASSWORD)');
  if (kavitaApiKey && !isKavitaAuthKeyShape(kavitaApiKey)) {
    invalid.push('KAVITA_API_KEY (a Kavita auth key is 8 to 32 letters and digits, or a GUID)');
  }
  const absPassword = env.AUDIOBOOKSHELF_PASSWORD?.trim() ?? '';
  if (!absPassword) missing.push('AUDIOBOOKSHELF_PASSWORD');

  if (missing.length > 0 || invalid.length > 0) throw new BooksConfigError(missing, invalid);

  const kavitaAuth: KavitaAuth = kavitaApiKey
    ? { kind: 'apiKey', apiKey: kavitaApiKey }
    : {
        kind: 'password',
        username: env.KAVITA_USERNAME?.trim() || KAVITA_DEFAULT_USERNAME,
        password: kavitaPassword,
      };

  return {
    kavita: {
      baseUrl: env.KAVITA_URL?.trim() || KAVITA_CLUSTER_URL_DEFAULT,
      auth: kavitaAuth,
      publicUrl: (env.KAVITA_PUBLIC_URL?.trim() || KAVITA_PUBLIC_URL_DEFAULT).replace(/\/+$/, ''),
    },
    audiobookshelf: {
      baseUrl: env.AUDIOBOOKSHELF_URL?.trim() || AUDIOBOOKSHELF_CLUSTER_URL_DEFAULT,
      username: env.AUDIOBOOKSHELF_USERNAME?.trim() || AUDIOBOOKSHELF_DEFAULT_USERNAME,
      password: absPassword,
      publicUrl: (
        env.AUDIOBOOKSHELF_PUBLIC_URL?.trim() || AUDIOBOOKSHELF_PUBLIC_URL_DEFAULT
      ).replace(/\/+$/, ''),
    },
  };
}
