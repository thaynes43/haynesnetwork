// DESIGN-053 D-03..D-05 — the pure half of the owed-check runner: a row's timing at a given instant, a query's
// placeholders, how one automated check's observation is judged against its `expect`, and how a row's checks combine.
// No I/O here.
import type { OwedAutoCheck, OwedCheckRow } from './tracker';

/**
 * One automated check's outcome. `wait`: what it waits for has not happened; `error`: it could not be evaluated;
 * `not_run`: the pass had no time left for it (D-09 B2), so nothing is known about it.
 */
export type CheckResult = 'pass' | 'fail' | 'wait' | 'error' | 'not_run';

/** A row's automated verdict: a combined CheckResult, or why nothing ran. */
export type AutoVerdict = CheckResult | 'manual' | 'not_yet' | 'closed' | 'skipped';

/** What a source returned: SQL rows, or one number from a metric query. */
export type Observation =
  | {
      kind: 'rows';
      rows: Record<string, unknown>[];
      /** The first column's paths that do not exist, when the source was asked to look (`findMissingPaths`). */
      missingPaths?: string[];
    }
  | { kind: 'value'; value: number };

export interface Judgement {
  result: Exclude<CheckResult, 'error' | 'not_run'>;
  /** The conditions that did not hold, in words (empty on a pass). */
  unmet: string[];
  /** A short, loggable view of what was observed. */
  observed: Record<string, unknown>;
}

/** The longest range one metric query asks for (Loki refuses more than 30 days and an hour). */
const MAX_SINCE_SECONDS = 30 * 24 * 3600;
/** Loki's `retention_period` (haynes-ops, observability/loki). Older lines are gone, so a count over them is not 0. */
export const LOKI_RETENTION_DAYS = 90;
const SAMPLE_ROWS = 5;

/** The instant a check looks back to: its own `since`, else the row's `not_before`, else the day it was opened. */
export function checkSince(row: OwedCheckRow, check?: Pick<OwedAutoCheck, 'since'>): number {
  return Date.parse(check?.since ?? row.not_before ?? `${row.opened}T00:00:00Z`);
}

/** Whole seconds from `checkSince` to the evaluation instant, at least a minute. */
function sinceSeconds(
  row: OwedCheckRow,
  evalAt: number,
  check?: Pick<OwedAutoCheck, 'since'>,
): number {
  return Math.max(60, Math.ceil((evalAt - checkSince(row, check)) / 1000));
}

/**
 * Expand a query's placeholders. `$SINCE` becomes a LogQL/PromQL range from `checkSince` to the evaluation instant
 * (at least a minute, at most 30 days), so a check counts only what happened after its event.
 */
export function expandQuery(
  query: string,
  row: OwedCheckRow,
  evalAt: number,
  check?: Pick<OwedAutoCheck, 'since'>,
): string {
  if (!query.includes('$SINCE')) return query;
  const seconds = Math.min(MAX_SINCE_SECONDS, sinceSeconds(row, evalAt, check));
  return query.replaceAll('$SINCE', `${seconds}s`);
}

/** One query to send, and the instant it is evaluated at. */
export interface PlannedQuery {
  query: string;
  at: number;
}

const UNIT_SECONDS: Record<string, number> = {
  ms: 0.001,
  s: 1,
  m: 60,
  h: 3600,
  d: 86_400,
  w: 7 * 86_400,
  y: 365 * 86_400,
};

/** The query without its quoted text, which may hold any bracket. */
const withoutStrings = (query: string) => query.replace(/"(?:\\.|[^"\\])*"|`[^`]*`/g, '""');

/** The longest range written out in a query (`[15m]`, `[1h30m]`), in seconds; 0 when it has none. */
function literalRangeSeconds(query: string): number {
  let longest = 0;
  for (const [, range] of withoutStrings(query).matchAll(/\[((?:\d+(?:ms|[smhdwy]))+)\]/g)) {
    let seconds = 0;
    for (const [, n, unit] of range!.matchAll(/(\d+)(ms|[smhdwy])/g))
      seconds += Number(n) * UNIT_SECONDS[unit!]!;
    longest = Math.max(longest, seconds);
  }
  return longest;
}

/**
 * True for a plain count over `$SINCE`: `count_over_time({...} ... [$SINCE])`, alone or inside one `sum` (also
 * `sum by (...)`). Only such a query can be asked in parts and added up. A max, a rate, a ratio, a comparison or a
 * difference of two counts cannot.
 */
export function isPlainCount(query: string): boolean {
  const count = String.raw`count_over_time\s*\(\s*\{[^{}]*\}[^{}[\]]*\[\$SINCE\]\s*\)`;
  const sum = String.raw`sum\s*(?:(?:by|without)\s*\([^()]*\)\s*)?\(\s*${count}\s*\)`;
  return new RegExp(String.raw`^\s*(?:${count}|${sum})\s*$`).test(withoutStrings(query));
}

/**
 * The queries that answer one check at `evalAt`; their numbers are added up (D-09 B3). Only a Loki count that looks back
 * more than 30 days needs more than one: windows of at most 30 days, newest first. Loki's range is (at - range, at], so
 * the next window is evaluated exactly where the one before it starts: no gap, and no line counted twice.
 *
 * Throws, so that the check reads `error`, when the period has no real start, when Loki no longer has the whole period,
 * and when a query over more than 30 days is not a plain count. Prometheus keeps its clamp to 30 days; SQL has no
 * period.
 */
export function planQueries(
  row: OwedCheckRow,
  check: Pick<OwedAutoCheck, 'source' | 'query' | 'since'>,
  evalAt: number,
  now: number,
): PlannedQuery[] {
  const ranged = check.query.includes('$SINCE');
  if (!Number.isFinite(evalAt) || (ranged && !Number.isFinite(checkSince(row, check)))) {
    throw new Error('the start or the end of its period is not a date');
  }
  if (check.source !== 'loki') {
    return [{ query: expandQuery(check.query, row, evalAt, check), at: evalAt }];
  }
  const start = ranged
    ? Math.min(evalAt, checkSince(row, check))
    : evalAt - literalRangeSeconds(check.query) * 1000;
  if (start < now - LOKI_RETENTION_DAYS * 86_400_000) {
    throw new Error(
      `starts ${new Date(start).toISOString()}, before the ${LOKI_RETENTION_DAYS} days of logs Loki keeps: give the check a later \`since\``,
    );
  }
  if (!ranged) return [{ query: check.query, at: evalAt }];

  const total = sinceSeconds(row, evalAt, check);
  if (total > MAX_SINCE_SECONDS && !isPlainCount(check.query)) {
    throw new Error(
      'looks back more than 30 days and is not a plain count_over_time, so it cannot be added up: give the check a later `since`',
    );
  }
  const windows: PlannedQuery[] = [];
  for (let asked = 0; asked < total; asked += MAX_SINCE_SECONDS) {
    const seconds = Math.min(MAX_SINCE_SECONDS, total - asked);
    windows.push({
      query: check.query.replaceAll('$SINCE', `${seconds}s`),
      at: evalAt - asked * 1000,
    });
  }
  return windows;
}

/**
 * One observation from the answers to a check's queries. More than one answer is a Loki count asked in windows, so the
 * numbers add up. No answer is not 0: it throws, because 0 would read as "nothing happened".
 */
export function addUp(answers: readonly Observation[]): Observation {
  const [first] = answers;
  if (!first) throw new Error('no query was asked');
  if (answers.length === 1) return first;
  let value = 0;
  for (const answer of answers) {
    if (answer.kind !== 'value') throw new Error('only numbers can be added up');
    value += answer.value;
  }
  return { kind: 'value', value };
}

export interface RowTiming {
  overdue: boolean;
  /** Whole hours past `due` for an overdue row, else null. */
  overdueHours: number | null;
  /** True when the automated checks should run now (pending, has `auto`, `not_before` reached). */
  evaluable: boolean;
  /** The verdict when nothing runs: closed, manual or not yet. Null when the row is evaluable. */
  idleVerdict: AutoVerdict | null;
}

export function rowTiming(row: OwedCheckRow, now: number): RowTiming {
  if (row.status !== 'pending') {
    return { overdue: false, overdueHours: null, evaluable: false, idleVerdict: 'closed' };
  }
  const due = Date.parse(row.due);
  const overdue = now > due;
  const overdueHours = overdue ? Math.floor((now - due) / 3_600_000) : null;
  if (!row.auto) return { overdue, overdueHours, evaluable: false, idleVerdict: 'manual' };
  if (row.not_before && now < Date.parse(row.not_before)) {
    return { overdue, overdueHours, evaluable: false, idleVerdict: 'not_yet' };
  }
  return { overdue, overdueHours, evaluable: true, idleVerdict: null };
}

/** fail > error > not_run > wait > pass: one failing check fails the row, an unread one hides a wait and a pass. */
export function combineResults(results: readonly CheckResult[]): CheckResult {
  for (const r of ['fail', 'error', 'not_run', 'wait'] as const) if (results.includes(r)) return r;
  return 'pass';
}

const HOUR_MS = 3_600_000;

/**
 * The rows in the order this pass asks them: it starts one row further every hour (D-09 B2), so that a slow source does
 * not always cost the same rows their turn. Nothing is stored. The hour is rounded, because the CronJob starts at :50
 * and may start up to ten minutes late; both belong to the same pass.
 */
export function rotateForPass<T>(rows: readonly T[], now: number): T[] {
  if (rows.length === 0) return [];
  const first = Math.round(now / HOUR_MS) % rows.length;
  return [...rows.slice(first), ...rows.slice(0, first)];
}

function toNumberish(v: unknown): number | string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return v;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof Date) return v.toISOString();
  const s = String(v);
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : s;
}

function firstCell(rows: Record<string, unknown>[]): unknown {
  const first = rows[0];
  return first ? Object.values(first)[0] : undefined;
}

/** The non-empty text values of the first column, which a `paths_exist` check reads as file paths. */
export function firstColumnPaths(rows: readonly Record<string, unknown>[]): string[] {
  return rows
    .map((r) => Object.values(r)[0])
    .filter((p): p is string => typeof p === 'string' && p.trim() !== '');
}

function compact(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] =
      typeof v === 'string' && v.length > 160
        ? `${v.slice(0, 157)}...`
        : typeof v === 'bigint'
          ? Number(v)
          : v;
  }
  return out;
}

/** Judge one observation against a check's `expect`. A mismatch is a `fail` or a `wait` as the check says. */
export function judge(
  check: Pick<OwedAutoCheck, 'expect' | 'mismatch'>,
  obs: Observation,
): Judgement {
  const e = check.expect;
  const unmet: string[] = [];
  const observed: Record<string, unknown> = {};

  let value: number | string | null;
  if (obs.kind === 'rows') {
    const n = obs.rows.length;
    observed.rows = n;
    observed.sample = obs.rows.slice(0, SAMPLE_ROWS).map(compact);
    if (e.rows !== undefined && n !== e.rows) unmet.push(`rows ${n} != ${e.rows}`);
    if (e.min_rows !== undefined && n < e.min_rows) unmet.push(`rows ${n} < ${e.min_rows}`);
    if (e.max_rows !== undefined && n > e.max_rows) unmet.push(`rows ${n} > ${e.max_rows}`);
    if (e.paths_exist) {
      const paths = firstColumnPaths(obs.rows);
      const missing = obs.missingPaths;
      // Never looked up here: a share that does not answer would hold the whole pass.
      if (!missing) throw new Error('the source did not look for the paths');
      observed.paths = paths.length;
      observed.missing = missing.slice(0, SAMPLE_ROWS);
      if (missing.length > 0) unmet.push(`${missing.length} of ${paths.length} paths missing`);
    }
    value = toNumberish(firstCell(obs.rows));
  } else {
    value = obs.value;
    observed.value = obs.value;
  }

  if (e.eq !== undefined || e.min !== undefined || e.max !== undefined) {
    if (obs.kind === 'rows') observed.value = value;
    if (e.eq !== undefined) {
      const same =
        typeof e.eq === 'number'
          ? typeof value === 'number' && value === e.eq
          : String(value) === e.eq;
      if (!same) unmet.push(`value ${JSON.stringify(value)} != ${JSON.stringify(e.eq)}`);
    }
    if (e.min !== undefined && !(typeof value === 'number' && value >= e.min)) {
      unmet.push(`value ${JSON.stringify(value)} < ${e.min}`);
    }
    if (e.max !== undefined && !(typeof value === 'number' && value <= e.max)) {
      unmet.push(`value ${JSON.stringify(value)} > ${e.max}`);
    }
  }

  const result = unmet.length === 0 ? 'pass' : check.mismatch === 'wait' ? 'wait' : 'fail';
  return { result, unmet, observed };
}

/** A row's state for the reports (one per row, every run). */
export interface RowReport {
  id: string;
  legacy?: string;
  title: string;
  owner: string;
  status: OwedCheckRow['status'];
  due: string;
  overdue: boolean;
  overdueHours: number | null;
  auto: AutoVerdict;
}

/** The GitHub issue body: the overdue rows first, then what is pending and not yet due. */
export function renderMarkdown(reports: readonly RowReport[], now: number): string {
  const pending = reports.filter((r) => r.status === 'pending');
  const overdue = pending.filter((r) => r.overdue);
  const waiting = pending.filter((r) => !r.overdue);
  const cell = (s: string) => s.replaceAll('|', '\\|');
  const line = (r: RowReport, late: string | null) =>
    `| ${r.id} | ${r.legacy ?? ''} | ${cell(r.title)} | ${r.due} |${late === null ? '' : ` ${late} |`} ${cell(r.owner)} |`;
  const overdueHead =
    '| Id | Was | Check | Due (UTC) | Late by | Owner |\n|---|---|---|---|---|---|';
  const waitingHead = '| Id | Was | Check | Due (UTC) | Owner |\n|---|---|---|---|---|';
  const out = [
    `<!-- owed-checks-overdue: ${overdue.map((r) => r.id).join(',')} -->`,
    `Evaluated ${new Date(now).toISOString().slice(0, 16)}Z from \`.agents/owed-checks.yaml\` on main (DESIGN-053).`,
    '',
    `## Overdue (${overdue.length})`,
    '',
  ];
  if (overdue.length === 0) out.push('None.');
  else out.push(overdueHead, ...overdue.map((r) => line(r, `${r.overdueHours ?? 0} h`)));
  out.push('', `## Pending, not yet due (${waiting.length})`, '');
  if (waiting.length === 0) out.push('None.');
  else out.push(waitingHead, ...waiting.map((r) => line(r, null)));
  out.push(
    '',
    'To clear a row, record its result in `.agents/owed-checks.yaml` (`status` and a dated `evidence` line) and merge,',
    'or give it a new `due` with the day and the reason (the header of that file says where they go). This issue updates',
    'itself every hour and closes when nothing is overdue. The automated results are in Loki (`owed_check_result` lines',
    'from the in-cluster runner, namespace `downloads`); this Action cannot reach the data.',
  );
  return out.join('\n');
}
