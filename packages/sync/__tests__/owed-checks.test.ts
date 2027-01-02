// DESIGN-053 — the owed-check tracker and runner. The real tracker file must parse (a malformed row fails `test`, a
// required check); the evaluator, the guards and the run loop are tested on fixtures; the read-only ll-db source on a
// real SQLite file and app-db on the embedded Postgres 16 (read-only session, a write refused, a dropped connection).
// The time budget runs on fake timers; only the tests of the killed child process wait for real, a few seconds in all.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startPostgres, type StartedPostgres } from '@hnet/test-utils';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createConsoleLogger, type SyncLogger } from '../src/logger';
import {
  createBudget,
  QUERY_BUDGET_MS,
  QueryTimeoutError,
  withTimeLimit,
  type Budget,
} from '../src/owed-checks/budget';
import {
  addUp,
  combineResults,
  expandQuery,
  isPlainCount,
  judge,
  planQueries,
  renderMarkdown,
  rotateForPass,
  rowTiming,
} from '../src/owed-checks/evaluate';
import { isolatedSources } from '../src/owed-checks/isolated-sources';
import { QUERY_LIMIT_MS, runOwedChecks } from '../src/owed-checks/run';
import {
  assertSingleSelect,
  createSources,
  openAppDb,
  openLlDb,
  sumInstantResult,
  type Sources,
} from '../src/owed-checks/sources';
import { parseTracker, type OwedAutoCheck, type OwedCheckRow } from '../src/owed-checks/tracker';
import { parseOwedChecksArgs } from '../src/scripts/owed-checks';

const TRACKER = new URL('../../../.agents/owed-checks.yaml', import.meta.url);

function row(over: Partial<OwedCheckRow> = {}): OwedCheckRow {
  return {
    id: 'OC-900',
    title: 'a check',
    opened: '2026-10-06',
    due: '2026-10-07T12:00:00Z',
    owner: 'tests',
    status: 'pending',
    check: 'by hand',
    evidence: [],
    ...over,
  };
}

const yamlRow = (body: string) => `version: 1\nchecks:\n${body}`;
const BASE_ROW = `  - id: OC-001
    title: t
    opened: 2026-10-06
    due: 2026-10-07T12:00:00Z
    owner: OP1
    status: pending
    check: c
`;

/** A budget that never ends, for the tests that are not about time. */
const NO_LIMIT: Budget = { left: () => Number.MAX_SAFE_INTEGER };

/** What `tsx` gives the runner, so that a child process can read TypeScript under vitest too. */
const TSX_ARGV = [
  '--disable-warning=ExperimentalWarning',
  '--import',
  pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href,
];
/** A SQLite query that reads only, passes the guard and never ends. */
const ENDLESS_SQL =
  'with recursive c(x) as (select 1 union all select x + 1 from c) select count(*) from c';

function captureLogger(): SyncLogger & {
  lines: { msg: string; fields: Record<string, unknown> }[];
} {
  const lines: { msg: string; fields: Record<string, unknown> }[] = [];
  const push = (msg: string, fields?: Record<string, unknown>) =>
    lines.push({ msg, fields: fields ?? {} });
  return { lines, info: push, warn: push, error: push };
}

describe('the tracker file', () => {
  it('parses and validates (.agents/owed-checks.yaml)', async () => {
    const tracker = parseTracker(await readFile(TRACKER, 'utf8'));
    expect(tracker.checks.length).toBeGreaterThan(0);
    for (const r of tracker.checks) expect(r.id).toMatch(/^OC-\d{3}$/);
  });

  it('has no plain value cut short by a YAML comment (quote a value that holds " #")', async () => {
    const cut = (await readFile(TRACKER, 'utf8'))
      .split('\n')
      .filter((l) => /^\s+[a-z_]+: [^"'|>\s[{].* #/.test(l));
    expect(cut).toEqual([]);
  });

  it('refuses a day or an instant that does not exist', () => {
    const due = (v: string) => yamlRow(BASE_ROW.replace('2026-10-07T12:00:00Z', v));
    const opened = (v: string) => yamlRow(BASE_ROW.replace('opened: 2026-10-06', `opened: ${v}`));
    for (const v of ['2026-13-12', '2026-02-31', '2026-02-29', '2026-10-00'])
      expect(() => parseTracker(opened(v)), v).toThrow(/opened: not a real date/);
    for (const v of ['2026-02-31T12:00:00Z', '2026-13-01T12:00Z', '2026-10-07T24:00:00Z'])
      expect(() => parseTracker(due(v)), v).toThrow(/due: not a real date/);
    expect(() => parseTracker(opened('2028-02-29'))).not.toThrow();
    expect(() => parseTracker(due('2026-10-31T23:59Z'))).not.toThrow();
  });

  it('refuses a `$SINCE` check that is pinned before its own start', () => {
    const pinned = (at: string, query: string, since = '') =>
      yamlRow(`${BASE_ROW}    auto_covers: all
    auto:
      - {name: n, source: loki, query: '${query}', at: ${at}, ${since}expect: {max: 0}}
`);
    // At the start itself the period is empty, so that is refused too.
    for (const at of ['2026-10-05T00:00:00Z', '2026-10-06T00:00:00Z'])
      expect(() => parseTracker(pinned(at, 'x[$SINCE]')), at).toThrow(
        /counts from 2026-10-06T00:00:00Z, which is not before its `at`/,
      );
    // The check's own `since` is its start, not the day the row was opened.
    expect(() =>
      parseTracker(pinned('2026-10-05T00:00:00Z', 'x[$SINCE]', 'since: 2026-10-01T00:00:00Z, ')),
    ).not.toThrow();
    expect(() => parseTracker(pinned('2026-10-05T00:00:00Z', 'x[1h]'))).not.toThrow();
    expect(() => parseTracker(pinned('2026-10-07T00:00:00Z', 'x[$SINCE]'))).not.toThrow();
  });

  it('rejects duplicate ids, a closed row without evidence and auto without auto_covers', () => {
    expect(() => parseTracker(yamlRow(BASE_ROW + BASE_ROW))).toThrow(/duplicate id OC-001/);
    expect(() =>
      parseTracker(yamlRow(BASE_ROW.replace('status: pending', 'status: passed'))),
    ).toThrow(/needs evidence/);
    const withAuto = `${BASE_ROW}    auto:\n      - {name: n, source: app-db, query: select 1, expect: {rows: 1}}\n`;
    expect(() => parseTracker(yamlRow(withAuto))).toThrow(/needs `auto_covers`/);
    expect(
      parseTracker(yamlRow(`${withAuto}    auto_covers: all\n`)).checks[0]?.auto?.[0]?.mismatch,
    ).toBe('fail');
  });

  it('rejects a failed row with no follow-up, a bad due and SQL-only conditions on a metric check', () => {
    const failed =
      BASE_ROW.replace('status: pending', 'status: failed') +
      '    evidence: ["2026-10-06 failed"]\n';
    expect(() => parseTracker(yamlRow(failed))).toThrow(/names its follow-up/);
    expect(() =>
      parseTracker(yamlRow(BASE_ROW.replace('2026-10-07T12:00:00Z', '2026-10-07 12:00'))),
    ).toThrow(/UTC timestamp/);
    const metric = `${BASE_ROW}    auto_covers: all\n    auto:\n      - {name: n, source: loki, query: x, expect: {rows: 0}}\n`;
    expect(() => parseTracker(yamlRow(metric))).toThrow(/apply to app-db and ll-db checks only/);
    const sqlAt = `${BASE_ROW}    auto_covers: all\n    auto:\n      - {name: n, source: ll-db, query: select 1, at: 2026-10-07T00:00:00Z, expect: {rows: 0}}\n`;
    expect(() => parseTracker(yamlRow(sqlAt))).toThrow(/for loki and prometheus checks only/);
  });

  it('refuses a pending row that no OpenProject item carries; a closed row keeps its owner (D-09 A1)', () => {
    const owned = (owner: string, status = 'pending') =>
      yamlRow(
        BASE_ROW.replace('owner: OP1', `owner: ${owner}`).replace('pending', status) +
          (status === 'pending' ? '' : '    evidence: ["2026-10-07 passed"]\n'),
      );
    for (const owner of ['haynesnetwork coordinator (books)', 'OP', 'OP0', 'op815', 'OP815 books'])
      expect(() => parseTracker(owned(owner)), owner).toThrow(/OC-001.*OP<number>/);
    expect(parseTracker(owned('OP815')).checks[0]?.owner).toBe('OP815');
    expect(() => parseTracker(owned('haynesnetwork coordinator (books)', 'passed'))).not.toThrow();
  });

  it('a row gets two new dates; a third names who decided it (D-09 A3)', () => {
    const moved = (...entries: string[]) =>
      yamlRow(`${BASE_ROW}    moved:\n${entries.map((e) => `      - ${e}\n`).join('')}`);
    const plain = '{day: 2026-11-01, reason: no person has used it yet}';
    const decided = '{day: 2026-12-01, reason: still no use, decided_by: the owner}';
    expect(parseTracker(moved(plain, plain)).checks[0]?.moved).toHaveLength(2);
    expect(() => parseTracker(moved(plain, plain, plain))).toThrow(/new date 3 .*`decided_by`/);
    // A decision for an earlier move does not cover the third.
    expect(() => parseTracker(moved(decided, decided, plain))).toThrow(/new date 3/);
    expect(() => parseTracker(moved(plain, plain, decided, plain))).toThrow(/new date 4/);
    expect(() =>
      parseTracker(moved(plain, plain, "{day: 2026-12-01, reason: r, decided_by: ' '}")),
    ).toThrow(/decided_by/);
    expect(parseTracker(moved(plain, plain, decided)).checks[0]?.moved?.[2]?.decided_by).toBe(
      'the owner',
    );
    expect(() => parseTracker(moved('{day: 2026-11-01}'))).toThrow(/reason/);
    expect(() => parseTracker(moved('{day: soon, reason: r}'))).toThrow(/a date like/);
  });
});

describe('row timing', () => {
  const now = Date.parse('2026-10-07T15:30:00Z');

  it('a pending row past due is overdue by whole hours; a closed row never is', () => {
    expect(rowTiming(row(), now)).toMatchObject({
      overdue: true,
      overdueHours: 3,
      idleVerdict: 'manual',
    });
    expect(rowTiming(row({ status: 'passed' }), now)).toMatchObject({
      overdue: false,
      idleVerdict: 'closed',
    });
    expect(rowTiming(row({ due: '2026-10-08T00:00:00Z' }), now)).toMatchObject({
      overdue: false,
      overdueHours: null,
    });
  });

  it('automated checks wait for not_before', () => {
    const auto = [
      {
        name: 'n',
        source: 'app-db' as const,
        query: 'select 1',
        expect: { rows: 1 },
        mismatch: 'fail' as const,
      },
    ];
    const r = row({
      auto,
      auto_covers: 'all',
      not_before: '2026-10-07T16:00:00Z',
      due: '2026-10-07T18:00:00Z',
    });
    expect(rowTiming(r, now)).toMatchObject({ evaluable: false, idleVerdict: 'not_yet' });
    expect(rowTiming(r, Date.parse('2026-10-07T16:00:00Z'))).toMatchObject({
      evaluable: true,
      idleVerdict: null,
    });
  });
});

describe('queries and judgement', () => {
  it('$SINCE spans from the check or row start to the evaluation instant, clamped', () => {
    const r = row({ not_before: '2026-10-07T09:00:00Z' });
    expect(expandQuery('x[$SINCE]', r, Date.parse('2026-10-07T10:00:00Z'))).toBe('x[3600s]');
    expect(expandQuery('x[$SINCE]', r, Date.parse('2026-10-07T09:00:10Z'))).toBe('x[60s]');
    expect(expandQuery('x[$SINCE]', r, Date.parse('2026-12-07T09:00:00Z'))).toBe(
      `x[${30 * 86400}s]`,
    );
    expect(
      expandQuery('[$SINCE]', r, Date.parse('2026-10-07T10:00:00Z'), {
        since: '2026-10-07T08:00:00Z',
      }),
    ).toBe('[7200s]');
    expect(expandQuery('[$SINCE]', row(), Date.parse('2026-10-06T01:00:00Z'))).toBe('[3600s]');
  });

  it('row counts, values and a mismatch that waits', () => {
    const rows = { kind: 'rows' as const, rows: [{ n: '484' }] };
    expect(judge({ expect: { rows: 0 }, mismatch: 'wait' }, rows).result).toBe('wait');
    expect(judge({ expect: { rows: 0 }, mismatch: 'fail' }, rows).result).toBe('fail');
    expect(judge({ expect: { eq: 484 }, mismatch: 'fail' }, rows).result).toBe('pass');
    expect(judge({ expect: { min: 500 }, mismatch: 'fail' }, rows).unmet).toEqual([
      'value 484 < 500',
    ]);
    expect(
      judge(
        { expect: { eq: 'wrong_volume' }, mismatch: 'wait' },
        { kind: 'rows', rows: [{ r: null }] },
      ).result,
    ).toBe('wait');
    expect(
      judge(
        { expect: { eq: 'wrong_volume' }, mismatch: 'wait' },
        { kind: 'rows', rows: [{ r: 'wrong_volume' }] },
      ).result,
    ).toBe('pass');
    expect(
      judge({ expect: { max: 100 }, mismatch: 'fail' }, { kind: 'value', value: 101 }).result,
    ).toBe('fail');
    expect(judge({ expect: { min: 1 }, mismatch: 'fail' }, { kind: 'rows', rows: [] }).result).toBe(
      'fail',
    );
  });

  it('paths_exist reads the first column and ignores empty values', () => {
    const check = { expect: { paths_exist: true as const }, mismatch: 'fail' as const };
    const obs = {
      kind: 'rows' as const,
      rows: [{ f: '/here' }, { f: '' }, { f: null }, { f: '/gone' }],
      missingPaths: ['/gone'],
    };
    const j = judge(check, obs);
    expect(j.result).toBe('fail');
    expect(j.observed).toMatchObject({ paths: 2, missing: ['/gone'] });
    expect(judge(check, { kind: 'rows', rows: [{ f: '/here' }], missingPaths: [] }).result).toBe(
      'pass',
    );
    // Not looked up by the source: an error, never a pass and never a look from the runner's own process.
    expect(() => judge(check, { kind: 'rows', rows: [{ f: '/here' }] })).toThrow(/did not look/);
  });

  it('a row reads fail > error > not_run > wait > pass, whatever the order of its checks', () => {
    const order = ['fail', 'error', 'not_run', 'wait', 'pass'] as const;
    order.forEach((worst, i) => {
      expect(combineResults(order.slice(i))).toBe(worst);
      expect(combineResults(order.slice(i).reverse())).toBe(worst);
    });
  });
});

describe('read-only sources', () => {
  const dir = mkdtempSync(join(tmpdir(), 'owed-checks-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('the SQL guard lets one SELECT or WITH through and nothing else', () => {
    expect(() => assertSingleSelect('select 1;')).not.toThrow();
    expect(() =>
      assertSingleSelect('-- note\n with x as (select 1) select * from x'),
    ).not.toThrow();
    expect(() => assertSingleSelect('delete from books')).toThrow(/only a SELECT/);
    expect(() => assertSingleSelect('select 1; delete from books')).toThrow(/only one statement/);
    expect(() => assertSingleSelect('pragma query_only = off')).toThrow(/only a SELECT/);
  });

  it('ll-db opens the file read-only: a write is refused by SQLite itself', async () => {
    const path = join(dir, 'll.db');
    const w = new DatabaseSync(path);
    w.exec("create table books (BookID text, BookFile text); insert into books values ('a', '/x')");
    w.close();
    const ll = openLlDb(path);
    expect(ll.query('select BookID from books')).toEqual([{ BookID: 'a' }]);
    expect(() => ll.query("insert into books values ('b', '/y')")).toThrow(
      /readonly|read-only|query_only/i,
    );
    ll.close();

    const sources = createSources({ llDbPath: path });
    await expect(
      sources.run({ source: 'll-db', query: "update books set BookFile = ''", at: 0 }),
    ).rejects.toThrow(/only a SELECT/);
    await expect(sources.run({ source: 'app-db', query: 'select 1', at: 0 })).rejects.toThrow(
      /not configured/,
    );
    await sources.close();
  });

  it('sums an instant-query answer and refuses a log query', () => {
    expect(
      sumInstantResult({ status: 'success', data: { resultType: 'vector', result: [] } }),
    ).toBe(0);
    expect(
      sumInstantResult({
        status: 'success',
        data: { resultType: 'vector', result: [{ value: [1, '3'] }, { value: [1, '4'] }] },
      }),
    ).toBe(7);
    expect(
      sumInstantResult({ status: 'success', data: { resultType: 'scalar', result: [1, '2'] } }),
    ).toBe(2);
    expect(() =>
      sumInstantResult({ status: 'success', data: { resultType: 'streams', result: [] } }),
    ).toThrow(/metric query/);
  });

  it('an HTTP error is an error, whatever the body says', async () => {
    const body = JSON.stringify({ status: 'success', data: { resultType: 'vector', result: [] } });
    const fetchImpl = (async () => new Response(body, { status: 502 })) as typeof fetch;
    const sources = createSources({
      lokiUrl: 'http://loki:3100',
      prometheusUrl: 'http://prometheus:9090',
      fetchImpl,
    });
    for (const source of ['loki', 'prometheus'] as const)
      await expect(sources.run({ source, query: 'x', at: 0 }), source).rejects.toThrow(/HTTP 502/);
  });

  it('queries Loki at the pinned instant over GET', async () => {
    const seen: string[] = [];
    const fetchImpl = (async (url: URL | string) => {
      seen.push(String(url));
      return new Response(
        JSON.stringify({
          status: 'success',
          data: { resultType: 'vector', result: [{ value: [0, '5'] }] },
        }),
      );
    }) as typeof fetch;
    const sources = createSources({ lokiUrl: 'http://loki:3100', fetchImpl });
    const at = Date.parse('2026-10-07T07:45:00Z');
    expect(await sources.run({ source: 'loki', query: 'sum(x)', at })).toEqual({
      kind: 'value',
      value: 5,
    });
    expect(seen[0]).toContain('/loki/api/v1/query?query=sum%28x%29&time=1791359100.000');
  });
});

describe('a run', () => {
  const tracker = parseTracker(
    yamlRow(`  - id: OC-001
    title: overdue manual
    opened: 2026-10-06
    due: 2026-10-07T00:00:00Z
    owner: OP1
    status: pending
    check: c
  - id: OC-002
    title: automated
    opened: 2026-10-06
    not_before: 2026-10-07T00:00:00Z
    due: 2026-10-08T00:00:00Z
    owner: OP1
    status: pending
    check: c
    auto_covers: all
    auto:
      - {name: waits, source: app-db, query: select 1, expect: {rows: 0}, mismatch: wait}
      - {name: later, source: loki, query: x, at: 2026-10-09T00:00:00Z, expect: {eq: 0}}
      - {name: broken, source: prometheus, query: y, expect: {eq: 0}}
  - id: OC-003
    title: done
    opened: 2026-10-06
    due: 2026-10-06T00:00:00Z
    owner: o
    status: passed
    check: c
    evidence: ["2026-10-06 passed"]
`),
  );
  const now = Date.parse('2026-10-07T12:00:00Z');

  it('logs the timing of every pending row, one result per check, one verdict per pending row, a summary', async () => {
    const log = captureLogger();
    const sources: Sources = {
      run: async (req) => {
        if (req.source === 'prometheus') throw new Error('HTTP 502');
        return { kind: 'rows', rows: [{ n: 1 }] };
      },
      close: async () => {},
    };
    const summary = await runOwedChecks(tracker, { now, sources, budget: NO_LIMIT, log });
    expect(summary).toMatchObject({ rows: 3, pending: 2, overdue: 1, evaluated: 1 });
    const results = log.lines
      .filter((l) => l.msg === 'owed_check_result')
      .map((l) => [l.fields.check, l.fields.result]);
    expect(results).toEqual([
      ['waits', 'wait'],
      ['later', 'wait'],
      ['broken', 'error'],
    ]);
    expect(log.lines.filter((l) => l.msg === 'owed_check').map((l) => l.fields)).toEqual([
      {
        id: 'OC-001',
        title: 'overdue manual',
        owner: 'OP1',
        status: 'pending',
        due: '2026-10-07T00:00:00Z',
        overdue: true,
        overdueHours: 12,
      },
      {
        id: 'OC-002',
        title: 'automated',
        owner: 'OP1',
        status: 'pending',
        due: '2026-10-08T00:00:00Z',
        overdue: false,
        overdueHours: null,
      },
    ]);
    expect(log.lines.filter((l) => l.msg === 'owed_check_verdict').map((l) => l.fields)).toEqual([
      { id: 'OC-001', auto: 'manual', autoCovers: null },
      { id: 'OC-002', auto: 'error', autoCovers: 'all' },
    ]);
    expect(log.lines.at(-1)?.msg).toBe('owed_checks_run');
  });

  it('lets the source look for the paths, and never looks itself', async () => {
    const here = fileURLToPath(import.meta.url); // exists in this process
    const check = (name: string) => `
      - {name: ${name}, source: ll-db, query: select ${name}, expect: {paths_exist: true}}`;
    const files = parseTracker(
      yamlRow(
        `${BASE_ROW}    auto_covers: all\n    auto:${check('only_there')}${check('only_here')}
      - {name: no_paths, source: ll-db, query: select 1, expect: {rows: 0}}\n`,
      ),
    );
    const log = captureLogger();
    const asked: unknown[] = [];
    await runOwedChecks(files, {
      now,
      budget: NO_LIMIT,
      log,
      sources: {
        run: async (req) => {
          asked.push(req.findMissingPaths ?? false);
          if (req.query === 'select 1') return { kind: 'rows', rows: [] };
          const f = req.query === 'select only_here' ? here : '/only/in/the/child';
          const missingPaths = f === here ? [here] : [];
          return {
            kind: 'rows',
            rows: [{ f }],
            ...(req.findMissingPaths ? { missingPaths } : {}),
          };
        },
        close: async () => {},
      },
    });
    expect(
      log.lines
        .filter((l) => l.msg === 'owed_check_result')
        .map((l) => [l.fields.check, l.fields.result]),
    ).toEqual([
      ['only_there', 'pass'],
      ['only_here', 'fail'],
      ['no_paths', 'pass'],
    ]);
    expect(asked).toEqual([true, true, false]);
  });

  it('with no sources it reports timing only, and the issue body lists the overdue rows', async () => {
    const log = captureLogger();
    const summary = await runOwedChecks(tracker, { now, sources: null, budget: NO_LIMIT, log });
    expect(log.lines.filter((l) => l.msg === 'owed_check_result')).toHaveLength(0);
    expect(summary.reports.find((r) => r.id === 'OC-002')?.auto).toBe('skipped');
    const md = renderMarkdown(summary.reports, now);
    expect(md).toContain('`owed_check_result`');
    expect(md.split('\n')[0]).toBe('<!-- owed-checks-overdue: OC-001 -->');
    expect(md).toContain('| OC-001 |  | overdue manual | 2026-10-07T00:00:00Z | 12 h | OP1 |');
    expect(md).toContain('## Pending, not yet due (1)');
  });
});

const DAY = 86_400_000;
const COUNT = 'sum(count_over_time({a="b"} |= "x" [$SINCE]))';

/** A stand-in for Loki that counts `events` the way Loki does: a range covers (time - range, time]. */
function countingLoki(events: number[]) {
  const asked: { at: number; seconds: number }[] = [];
  const fetchImpl = (async (input: URL | string) => {
    const url = new URL(String(input));
    const at = Number(url.searchParams.get('time')) * 1000;
    const seconds = Number(/\[(\d+)s\]/.exec(url.searchParams.get('query')!)![1]);
    asked.push({ at, seconds });
    const n = events.filter((e) => e > at - seconds * 1000 && e <= at).length;
    const result = n === 0 ? [] : [{ value: [at / 1000, String(n)] }];
    return new Response(
      JSON.stringify({ status: 'success', data: { resultType: 'vector', result } }),
    );
  }) as typeof fetch;
  const sources = createSources({
    lokiUrl: 'http://loki:3100',
    prometheusUrl: 'http://prometheus:9090',
    fetchImpl,
  });
  return { asked, sources };
}

describe('a period that is not there is never a 0', () => {
  const now = Date.parse('2026-10-20T12:50:00Z');
  const counting = (source: 'loki' | 'prometheus', over: object, since?: string) =>
    row({
      ...over,
      auto_covers: 'all',
      auto: [
        {
          name: 'n',
          source,
          query: COUNT,
          ...(since ? { since } : {}),
          expect: { max: 0 },
          mismatch: 'fail',
        },
      ],
    });
  async function pass(r: OwedCheckRow) {
    const log = captureLogger();
    const { sources, asked } = countingLoki([]);
    const summary = await runOwedChecks(
      { version: 1, checks: [r] },
      { now, sources, budget: NO_LIMIT, log },
    );
    const { fields } = log.lines.find((l) => l.msg === 'owed_check_result')!;
    return { fields, asked, summary };
  }

  it.each(['loki', 'prometheus'] as const)('%s: a start that is no date is an error', async (s) => {
    // The schema refuses such a row; this is the runner without it.
    const { fields, asked, summary } = await pass(counting(s, { opened: '2026-13-12' }));
    expect(fields.result).toBe('error');
    expect(fields.error).toMatch(/not a date/);
    expect(asked).toEqual([]);
    expect(summary).toMatchObject({ verdicts: { error: 1 }, closable: [] });
  });

  it.each(['loki', 'prometheus'] as const)('%s: a start that lies ahead waits', async (s) => {
    for (const r of [
      counting(s, {}, '2026-10-21T00:00:00Z'),
      counting(s, { opened: '2026-10-21' }),
    ]) {
      const { fields, asked, summary } = await pass(r);
      expect(fields).toMatchObject({
        result: 'wait',
        unmet: ['counts from 2026-10-21T00:00:00.000Z'],
      });
      expect(asked).toEqual([]);
      expect(summary).toMatchObject({ verdicts: { wait: 1 }, closable: [] });
    }
    // Once it has begun, it is asked.
    expect((await pass(counting(s, {}, '2026-10-20T12:40:00Z'))).asked).toHaveLength(1);
  });

  it('an empty plan and an empty list of answers are refused', () => {
    const check = { source: 'loki' as const, query: COUNT };
    expect(() => planQueries(row({ opened: 'soon' }), check, now, now)).toThrow(/not a date/);
    expect(() => planQueries(row(), check, Number.NaN, now)).toThrow(/not a date/);
    expect(() => addUp([])).toThrow(/no query was asked/);
    expect(addUp([1, 2, 4].map((value) => ({ kind: 'value', value })))).toEqual({
      kind: 'value',
      value: 7,
    });
  });

  it('an answer that is not a number is refused, never left out of the sum', () => {
    const count = { kind: 'value' as const, value: 1 };
    const rows = { kind: 'rows' as const, rows: [{ n: 1 }] };
    for (const answers of [
      [count, rows],
      [rows, count],
      [count, rows, count],
    ])
      expect(() => addUp(answers)).toThrow(/only numbers can be added up/);
  });
});

describe('a Loki count over more than 30 days (D-09 B3)', () => {
  const now = Date.parse('2027-01-02T12:50:07.123Z');
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 19) + 'Z';
  const countRow = (since: number, over: object = {}) =>
    row({
      opened: '2026-10-06',
      auto_covers: 'all',
      auto: [
        {
          name: 'n',
          source: 'loki',
          query: COUNT,
          since: iso(since),
          expect: { max: 0 },
          mismatch: 'fail',
          ...over,
        },
      ],
    });
  async function result(r: OwedCheckRow, events: number[]) {
    const log = captureLogger();
    const { sources, asked } = countingLoki(events);
    await runOwedChecks({ version: 1, checks: [r] }, { now, sources, budget: NO_LIMIT, log });
    return { fields: log.lines.find((l) => l.msg === 'owed_check_result')!.fields, asked };
  }

  it('finds an event that is 40 days old', async () => {
    const { fields, asked } = await result(countRow(now - 45 * DAY), [now - 40 * DAY]);
    expect(fields).toMatchObject({ result: 'fail', observed: { value: 1 } });
    expect(asked.map((w) => w.seconds)).toEqual([30 * 86_400, 15 * 86_400 + 1]);
  });

  it('counts every event once, the ones on a border included', async () => {
    const start = Date.parse(iso(now - 75 * DAY));
    const borders = [now, now - 30 * DAY, now - 60 * DAY];
    const around = borders.flatMap((b) => [b - 1, b, b + 1]).filter((e) => e <= now);
    const { fields, asked } = await result(countRow(start), [start + 1, ...around]);
    expect(fields.observed).toEqual({ value: 1 + around.length });
    expect(asked).toHaveLength(3);
    for (const w of asked) expect(w.seconds).toBeLessThanOrEqual(30 * 86_400);
  });

  it('one window that fails makes the whole count an error', async () => {
    const log = captureLogger();
    let calls = 0;
    const fetchImpl = (async () =>
      ++calls === 2
        ? new Response('too many outstanding requests', { status: 429 })
        : new Response(
            JSON.stringify({ status: 'success', data: { resultType: 'vector', result: [] } }),
          )) as typeof fetch;
    const summary = await runOwedChecks(
      { version: 1, checks: [countRow(now - 75 * DAY)] },
      {
        now,
        sources: createSources({ lokiUrl: 'http://loki:3100', fetchImpl }),
        budget: NO_LIMIT,
        log,
      },
    );
    const { fields } = log.lines.find((l) => l.msg === 'owed_check_result')!;
    expect(fields.result).toBe('error');
    expect(fields.error).toMatch(/HTTP 429/);
    expect(fields).not.toHaveProperty('observed');
    expect(summary.closable).toEqual([]);
  });

  it('asks once for 30 days or less, and once per 30 days after that', () => {
    const windows = (days: number) =>
      planQueries(
        row({ not_before: iso(Date.parse('2027-01-02T00:00:00Z') - days * DAY) }),
        { source: 'loki', query: COUNT },
        Date.parse('2027-01-02T00:00:00Z'),
        Date.parse('2027-01-02T00:00:00Z'),
      ).length;
    expect([1, 30, 31, 60, 61, 90].map(windows)).toEqual([1, 1, 2, 2, 3, 3]);
  });

  it('a start before the 90 days Loki keeps is an error and never 0', async () => {
    const old = await result(countRow(now - 91 * DAY), []);
    expect(old.fields).toMatchObject({ result: 'error' });
    expect(old.fields.error).toMatch(/before the 90 days of logs Loki keeps/);
    expect(old.asked).toEqual([]);
    expect((await result(countRow(now - 89 * DAY), [])).fields).toMatchObject({
      result: 'pass',
      observed: { value: 0 },
    });
    // The period counts, not the instant the query runs at: a pinned query, and a range that is written out.
    const pinned = { at: iso(now - 91 * DAY + 3_600_000), since: undefined };
    for (const query of ['count_over_time({a="b"}[2h])', 'count_over_time({a="b"}[1h30m])']) {
      const late = await result(countRow(now, { ...pinned, query }), []);
      expect(late.fields.error).toMatch(/90 days/);
    }
    const kept = {
      at: iso(now - 89 * DAY),
      since: undefined,
      query: 'count_over_time({a="b"}[2h])',
    };
    expect(planQueries(row(), countRow(now, kept).auto![0]!, Date.parse(kept.at), now)).toEqual([
      { query: kept.query, at: Date.parse(kept.at) },
    ]);
  });

  it('adds up plain counts only; anything else over 30 days is an error', async () => {
    for (const plain of [
      COUNT,
      'count_over_time({a="b"}[$SINCE])',
      'sum by (pod) (count_over_time({a=~"x(y|z){2}"} |~ "a)[1m]{" | json | (n > 1 or m="") [$SINCE]))',
    ])
      expect(isPlainCount(plain), plain).toBe(true);
    const others = [
      'max(max_over_time({a="b"} | unwrap n [$SINCE]))',
      'sum(rate({a="b"}[$SINCE]))',
      'max(count_over_time({a="b"}[$SINCE]))',
      'sum(count_over_time({a="b"}[$SINCE])) > 3',
      'sum(count_over_time({a="b"}[$SINCE])) / sum(count_over_time({a="c"}[$SINCE]))',
      'sum(count_over_time({a="b"}[$SINCE])) - sum(count_over_time({a="c"}[$SINCE]))',
      'sum(count_over_time({a="b"}[$SINCE] offset 1h))',
      '1 - sum(count_over_time({a="b"}[$SINCE]))',
    ];
    for (const query of others) {
      expect(isPlainCount(query), query).toBe(false);
      const far = await result(countRow(now - 31 * DAY, { query }), []);
      expect(far.fields.error, query).toMatch(/cannot be added up/);
      expect(far.asked).toEqual([]);
      // Up to 30 days it is one query, as before.
      expect((await result(countRow(now - 29 * DAY, { query }), [])).asked).toHaveLength(1);
    }
  });

  it('Prometheus keeps its clamp to 30 days', () => {
    const check = { source: 'prometheus' as const, query: 'increase(x[$SINCE])' };
    expect(planQueries(row({ not_before: iso(now - 200 * DAY) }), check, now, now)).toEqual([
      { query: `increase(x[${30 * 86_400}s])`, at: now },
    ]);
  });
});

describe('the order of a pass (D-09 B2)', () => {
  it('starts one row further every hourly pass, and a late start is the same pass', () => {
    const rows = ['a', 'b', 'c', 'd', 'e'];
    const first = (at: string) => rotateForPass(rows, Date.parse(at))[0];
    const firsts = [0, 1, 2, 3, 4, 5].map((h) => first(`2027-01-02T0${h}:50:09Z`));
    expect(new Set(firsts.slice(0, 5)).size).toBe(5);
    expect(firsts[5]).toBe(firsts[0]);
    expect(first('2027-01-02T01:00:30Z')).toBe(firsts[0]);
    const turned = rotateForPass(rows, Date.parse('2027-01-02T03:50:00Z'));
    expect([...turned].sort()).toEqual(rows);
    expect(turned[1]).toBe(rows[(rows.indexOf(turned[0]!) + 1) % 5]);
    expect(rotateForPass([], 0)).toEqual([]);
  });

  it('a pass asks its rows in that order, so the row that leads changes from pass to pass', async () => {
    const ids = ['OC-001', 'OC-002', 'OC-003'];
    const tracker = parseTracker(
      yamlRow(
        ids
          .map(
            (id) => `${BASE_ROW.replace('OC-001', id)}    auto_covers: all
    auto:
      - {name: n, source: app-db, query: select 1, expect: {max: 0}}
`,
          )
          .join(''),
      ),
    );
    const leaders: unknown[] = [];
    for (const hour of ['00', '01', '02']) {
      const log = captureLogger();
      const summary = await runOwedChecks(tracker, {
        now: Date.parse(`2026-10-08T${hour}:50:00Z`),
        log,
        budget: NO_LIMIT,
        sources: { run: async () => ({ kind: 'value', value: 0 }), close: async () => {} },
      });
      leaders.push(log.lines.find((l) => l.msg === 'owed_check_result')!.fields.id);
      // The reports and the two groups keep the order of the file.
      expect(summary.reports.map((r) => r.id)).toEqual(ids);
      expect(summary.closable).toEqual(ids);
    }
    expect([...leaders].sort()).toEqual(ids);
  });
});

describe('the time budget (D-09 B2)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const auto = (name: string, source: string) =>
    `{name: ${name}, source: ${source}, query: select 1, expect: {max: 0}}`;
  const lateRow = (id: string, checks: string[]) => `  - id: ${id}
    title: t
    opened: 2026-10-06
    due: 2026-10-07T00:00:00Z
    owner: OP1
    status: pending
    check: c
${checks.length ? `    auto_covers: all\n    auto:\n${checks.map((c) => `      - ${c}\n`).join('')}` : ''}`;
  // 2026-10-08T00:00Z is a pass that starts at the first of four rows.
  const now = Date.parse('2026-10-08T00:00:00Z');

  /** The budget of a process that started `ago` ms before the pass. */
  function startedBefore(ago: number): Budget {
    const start = performance.now() - ago;
    return createBudget(QUERY_BUDGET_MS, () => performance.now() - start);
  }

  it('a source that never answers: every overdue row is logged first, the rest is not_run, the pass ends in time', async () => {
    const tracker = parseTracker(
      yamlRow(
        lateRow('OC-001', [auto('a', 'loki')]) +
          lateRow('OC-002', [auto('a', 'loki')]) +
          lateRow('OC-003', [auto('a', 'app-db'), auto('b', 'loki')]) +
          lateRow('OC-004', [auto('a', 'app-db')]) +
          lateRow('OC-005', []),
      ),
    );
    expect(rotateForPass([1, 2, 3, 4], now)[0]).toBe(1);
    const log = captureLogger();
    const asked: string[] = [];
    const sources: Sources = {
      run: (req) => {
        asked.push(req.source);
        log.info('QUERY');
        return new Promise(() => {}); // and it ignores the signal
      },
      close: async () => {},
    };
    let ended = false;
    // Starting and reading the tracker took two seconds of the budget.
    const budget = startedBefore(2_000);
    const pass = runOwedChecks(tracker, { now, sources, budget, log }).then((s) => {
      ended = true;
      return s;
    });
    await vi.advanceTimersByTimeAsync(0);
    const beforeFirstQuery = log.lines.slice(
      0,
      log.lines.findIndex((l) => l.msg === 'QUERY'),
    );
    expect(
      beforeFirstQuery
        .filter((l) => l.msg === 'owed_check')
        .map((l) => [l.fields.id, l.fields.overdue]),
    ).toEqual(['OC-001', 'OC-002', 'OC-003', 'OC-004', 'OC-005'].map((id) => [id, true]));

    await vi.advanceTimersByTimeAsync(QUERY_BUDGET_MS - 2_000 - 1);
    expect(ended).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(ended).toBe(true);
    const summary = await pass;
    const results = log.lines
      .filter((l) => l.msg === 'owed_check_result')
      .map((l) => [l.fields.id, l.fields.check, l.fields.result]);
    // The first query had its full 60 s, so the source is at fault; the second was cut off by the budget.
    expect(results).toEqual([
      ['OC-001', 'a', 'error'],
      ['OC-002', 'a', 'not_run'],
      ['OC-003', 'a', 'not_run'],
      ['OC-003', 'b', 'not_run'],
      ['OC-004', 'a', 'not_run'],
    ]);
    expect(asked).toEqual(['loki', 'loki']);
    expect(summary).toMatchObject({ overdue: 5, evaluated: 1, notRun: 4, closable: [] });
    expect(summary.verdicts).toEqual({ error: 1, not_run: 3, manual: 1 });
    expect(log.lines.at(-1)).toMatchObject({ msg: 'owed_checks_run', fields: { notRun: 4 } });
  });

  it('a row with an unread check never reads pass and cannot be closed', async () => {
    const tracker = parseTracker(
      yamlRow(lateRow('OC-001', [auto('quick', 'app-db'), auto('slow', 'loki')])),
    );
    const log = captureLogger();
    const sources: Sources = {
      run: (req) =>
        req.source === 'loki'
          ? new Promise(() => {})
          : Promise.resolve({ kind: 'value', value: 0 }),
      close: async () => {},
    };
    const pass = runOwedChecks(tracker, {
      now,
      sources,
      budget: startedBefore(QUERY_BUDGET_MS - 10_000), // 10 s are left
      log,
    });
    await vi.advanceTimersByTimeAsync(10_000);
    const summary = await pass;
    expect(
      log.lines.filter((l) => l.msg === 'owed_check_result').map((l) => l.fields.result),
    ).toEqual(['pass', 'not_run']);
    expect(summary).toMatchObject({ verdicts: { not_run: 1 }, closable: [], notRun: 1 });
  });

  it('a count in windows that runs out of time reports no part of its sum', async () => {
    const tracker = parseTracker(
      yamlRow(
        lateRow('OC-001', [
          `{name: n, source: loki, query: 'count_over_time({a="b"}[$SINCE])', since: 2026-08-01T00:00:00Z, expect: {max: 0}}`,
        ]),
      ),
    );
    const log = captureLogger();
    let calls = 0;
    const sources: Sources = {
      run: () =>
        ++calls === 1 ? Promise.resolve({ kind: 'value', value: 0 }) : new Promise(() => {}),
      close: async () => {},
    };
    const pass = runOwedChecks(tracker, {
      now,
      sources,
      budget: startedBefore(QUERY_BUDGET_MS - 5_000),
      log,
    });
    await vi.advanceTimersByTimeAsync(5_000);
    await pass;
    const fields = log.lines.find((l) => l.msg === 'owed_check_result')!.fields;
    expect(fields.result).toBe('not_run');
    expect(fields).not.toHaveProperty('observed');
  });

  it.each([
    ['app-db', 30_000],
    ['ll-db', 30_000],
    ['loki', 60_000],
    ['prometheus', 60_000],
  ] as const)('%s gets %i ms for one query, and then reads error', async (source, limit) => {
    expect(QUERY_LIMIT_MS[source]).toBe(limit);
    const log = captureLogger();
    const pass = runOwedChecks(parseTracker(yamlRow(lateRow('OC-001', [auto('a', source)]))), {
      now,
      sources: { run: () => new Promise(() => {}), close: async () => {} },
      budget: NO_LIMIT,
      log,
    });
    const result = () => log.lines.find((l) => l.msg === 'owed_check_result')?.fields;
    await vi.advanceTimersByTimeAsync(limit - 1);
    expect(result()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(result()).toMatchObject({
      result: 'error',
      error: `no answer within ${limit / 1000} s`,
    });
    await pass;
  });

  it('the caller sees the timeout, not what aborting the work caused', async () => {
    const aborted = vi.fn();
    const limited = withTimeLimit(
      1_000,
      (signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            aborted();
            reject(new Error('This operation was aborted'));
          });
        }),
    );
    const seen = expect(limited).rejects.toThrow(QueryTimeoutError);
    await vi.advanceTimersByTimeAsync(1_000);
    await seen;
    expect(aborted).toHaveBeenCalledOnce();
    await expect(withTimeLimit(1_000, async () => 'answer')).resolves.toBe('answer');
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('what the alert rules read (D-06)', () => {
  // Copied from haynes-ops kubernetes/main/apps/downloads/owed-checks/app/lokirule.yaml (2026-10-06). This change must
  // work without a change there.
  const OVERDUE = String.raw`sum by (id) (count_over_time({namespace="downloads", container="main", pod=~"owed-checks-.*"} |= "\"msg\":\"owed_check\"" | json id, overdue | overdue="true" [75m])) > 0`;
  const FAILING = String.raw`sum by (id, check) (count_over_time({namespace="downloads", container="main", pod=~"owed-checks-.*"} |= "\"msg\":\"owed_check_result\"" | json id, check, result | result=~"fail|error" [75m])) > 0`;

  /** The `id`s of the lines a rule's pipeline keeps: its line filter, then its label filter on the JSON fields. */
  function alertIds(rule: string, lines: string[]): unknown[] {
    const contains = JSON.parse(/\|= ("(?:\\.|[^"\\])*")/.exec(rule)![1]!) as string;
    const [, label, op, value] = /\| (\w+)(=~|=)"([^"]*)" \[75m\]/.exec(rule)!;
    const wanted = new RegExp(op === '=~' ? `^(?:${value})$` : `^${value}$`);
    return lines
      .filter((l) => l.includes(contains))
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((f) => wanted.test(String(f[label!])))
      .map((f) => f.id);
  }

  it('OwedCheckOverdue sees each overdue row once, before any query; OwedCheckFailing sees fail and error, not not_run', async () => {
    const check = (source: string) => `
    auto_covers: all
    auto:
      - {name: n, source: ${source}, query: select 1, expect: {max: 0}}
`;
    const tracker = parseTracker(
      yamlRow(
        ['OC-001', 'OC-002', 'OC-003', 'OC-004']
          .map((id, i) =>
            BASE_ROW.replace('OC-001', id).replace(
              '    check: c\n',
              `    check: c${check(['app-db', 'll-db', 'loki', 'prometheus'][i]!)}`,
            ),
          )
          .join('') +
          BASE_ROW.replace('OC-001', 'OC-005').replace('2026-10-07T12', '2026-11-07T12'),
      ),
    );
    const lines: string[] = [];
    let linesAtFirstQuery = -1;
    const print = vi.spyOn(console, 'log').mockImplementation((l: string) => void lines.push(l));
    let left = 1;
    try {
      await runOwedChecks(tracker, {
        now: Date.parse('2026-10-08T00:00:00Z'),
        log: createConsoleLogger(),
        budget: { left: () => left },
        sources: {
          run: async (req) => {
            if (linesAtFirstQuery < 0) linesAtFirstQuery = lines.length;
            if (req.source === 'loki') {
              left = 0; // the fourth row gets no turn
              throw new Error('HTTP 502');
            }
            return { kind: 'value', value: req.source === 'app-db' ? 1 : 0 };
          },
          close: async () => {},
        },
      });
    } finally {
      print.mockRestore();
    }
    const overdue = ['OC-001', 'OC-002', 'OC-003', 'OC-004'];
    expect(alertIds(OVERDUE, lines)).toEqual(overdue);
    expect(alertIds(OVERDUE, lines.slice(0, linesAtFirstQuery))).toEqual(overdue);
    expect(alertIds(FAILING, lines)).toEqual(['OC-001', 'OC-003']);
    expect(lines.filter((l) => l.includes('"msg":"owed_check_verdict"'))).toHaveLength(5);
  });
});

describe('the summary line (D-09 B4)', () => {
  it('names the rows that can be closed and the rows with only the manual part left', async () => {
    const withAuto = (id: string, covers: string, source: string) =>
      `${BASE_ROW.replace('OC-001', id)}    auto_covers: ${covers}
    auto:
      - {name: n, source: ${source}, query: select 1, expect: {max: 0}, mismatch: wait}
`;
    const tracker = parseTracker(
      yamlRow(
        withAuto('OC-001', 'all', 'app-db') +
          withAuto('OC-002', 'part', 'app-db') +
          withAuto('OC-003', 'all', 'll-db') +
          withAuto('OC-004', 'part', 'll-db') +
          BASE_ROW.replace('OC-001', 'OC-005') +
          // Not due yet: a row can be closed as soon as its check has passed.
          withAuto('OC-006', 'all', 'app-db').replace('due: 2026-10-07', 'due: 2026-11-07') +
          withAuto('OC-007', 'part', 'app-db').replace('due: 2026-10-07', 'due: 2026-11-07'),
      ),
    );
    const log = captureLogger();
    await runOwedChecks(tracker, {
      now: Date.parse('2026-10-08T00:00:00Z'),
      log,
      budget: NO_LIMIT,
      sources: {
        run: async (req) => ({ kind: 'value', value: req.source === 'app-db' ? 0 : 1 }),
        close: async () => {},
      },
    });
    expect(log.lines.at(-1)).toMatchObject({
      msg: 'owed_checks_run',
      fields: {
        overdue: 5,
        closable: ['OC-001', 'OC-006'],
        manualPartLeft: ['OC-002', 'OC-007'],
        notRun: 0,
        verdicts: { pass: 4, wait: 2, manual: 1 },
      },
    });
  });
});

describe('the rows a pass evaluated (D-05)', () => {
  const now = Date.parse('2026-10-20T12:00:00Z');
  const check = (over: Partial<OwedAutoCheck> = {}): OwedAutoCheck => ({
    name: 'n',
    source: 'loki',
    query: COUNT,
    expect: { max: 0 },
    mismatch: 'fail',
    ...over,
  });
  const later = check({ at: '2026-10-21T00:00:00Z' });
  const ahead = check({ since: '2026-10-21T00:00:00Z' });
  const tooOld = check({ since: '2026-07-01T00:00:00Z' });
  const broken = check({ source: 'prometheus' });

  it.each([
    ['waits for its `at`', [later], 'wait', 0, 0],
    ['waits for its start', [ahead], 'wait', 0, 0],
    ['waits for both', [later, ahead], 'wait', 0, 0],
    ['has a period that is refused before the query', [tooOld], 'error', 0, 0],
    ['was asked', [check()], 'pass', 1, 1],
    ['was asked and got an error', [broken], 'error', 1, 1],
    ['waits with one check and was asked with another', [later, check()], 'wait', 1, 1],
  ] as const)('a row that %s', async (_, auto, verdict, evaluated, queries) => {
    let asked = 0;
    const summary = await runOwedChecks(
      { version: 1, checks: [row({ auto_covers: 'all', auto: [...auto] })] },
      {
        now,
        budget: NO_LIMIT,
        log: captureLogger(),
        sources: {
          run: async (req) => {
            asked += 1;
            if (req.source === 'prometheus') throw new Error('HTTP 502');
            return { kind: 'value', value: 0 };
          },
          close: async () => {},
        },
      },
    );
    expect(summary.verdicts).toEqual({ [verdict]: 1 });
    expect(summary).toMatchObject({ evaluated, notRun: 0 });
    expect(asked).toBe(queries);
  });
});

describe('sources that hang (D-09 B2)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'owed-hang-'));
  const llDbPath = join(dir, 'll.db');
  let silent: Server; // accepts a connection and never says a word
  let port = 0;
  beforeAll(async () => {
    const db = new DatabaseSync(llDbPath);
    db.exec(
      `create table books (BookFile text); insert into books values ('${llDbPath}'), ('/gone')`,
    );
    db.close();
    silent = createServer(() => {});
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    port = (silent.address() as AddressInfo).port;
  });
  afterAll(async () => {
    silent.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('a query that hangs is given up on time in every source, and the next one works', async () => {
    const sources = isolatedSources(
      {
        llDbPath,
        databaseUrl: `postgres://u:p@127.0.0.1:${port}/d`,
        lokiUrl: `http://127.0.0.1:${port}`,
        prometheusUrl: `http://127.0.0.1:${port}`,
      },
      TSX_ARGV,
    );
    const healthy = () =>
      sources.run({
        source: 'll-db',
        query: 'select BookFile from books',
        at: 0,
        findMissingPaths: true,
      });
    const books = {
      kind: 'rows',
      rows: [{ BookFile: llDbPath }, { BookFile: '/gone' }],
      missingPaths: ['/gone'],
    };
    for (const [source, query] of [
      ['ll-db', ENDLESS_SQL],
      ['app-db', 'select 1'],
      ['loki', 'x'],
      ['prometheus', 'x'],
    ] as const) {
      expect(await healthy()).toEqual(books); // the child is up, so the limit below is spent in the query
      const started = performance.now();
      await expect(
        withTimeLimit(150, (signal) => sources.run({ source, query, at: 0 }, signal)),
        source,
      ).rejects.toThrow(QueryTimeoutError);
      expect(performance.now() - started, source).toBeLessThan(2_000);
    }
    expect(await healthy()).toEqual(books);
    await expect(
      sources.run({ source: 'll-db', query: 'delete from books', at: 0 }),
    ).rejects.toThrow(/only a SELECT/);
    await sources.close();
  });

  /** Makes every child write down who it is and how it was started. */
  function tellingChild() {
    const noteFile = join(dir, 'child.json');
    const preload = join(dir, 'tell.mjs');
    writeFileSync(
      preload,
      `import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(noteFile)}, JSON.stringify({ pid: process.pid, started: [process.argv, process.execArgv] }));`,
    );
    return {
      execArgv: [...TSX_ARGV, '--import', pathToFileURL(preload).href],
      child: () =>
        JSON.parse(readFileSync(noteFile, 'utf8')) as { pid: number; started: string[][] },
    };
  }
  const isGone = (pid: number) =>
    vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(/ESRCH/), { timeout: 5_000 });
  const one = { source: 'll-db' as const, query: 'select 1 as n', at: 0 };

  it('giving up kills the child, and the next query gets a new one', async () => {
    const telling = tellingChild();
    const sources = isolatedSources({ llDbPath }, telling.execArgv);
    await sources.run(one);
    const { pid } = telling.child();
    await expect(
      withTimeLimit(100, (signal) => sources.run({ ...one, query: ENDLESS_SQL }, signal)),
    ).rejects.toThrow(QueryTimeoutError);
    await isGone(pid);
    expect(await sources.run(one)).toEqual({ kind: 'rows', rows: [{ n: 1 }] });
    const next = telling.child().pid;
    expect(next).not.toBe(pid);
    await sources.close();
    await isGone(next);
  });

  it('a child that dies fails the query it was running at once, and the next query works', async () => {
    const telling = tellingChild();
    const sources = isolatedSources({ llDbPath }, telling.execArgv);
    await sources.run(one);
    const dying = withTimeLimit(5_000, (signal) =>
      sources.run({ ...one, query: ENDLESS_SQL }, signal),
    );
    const failed = expect(dying).rejects.toThrow(/the query process ended \(SIGKILL\)/);
    process.kill(telling.child().pid, 'SIGKILL');
    await failed;
    expect(await sources.run(one)).toEqual({ kind: 'rows', rows: [{ n: 1 }] });
    await sources.close();
  });

  it('the connection string is not on the command line of the child', async () => {
    const telling = tellingChild();
    const databaseUrl = `postgres://reader:hunter2@127.0.0.1:${port}/d`;
    const sources = isolatedSources({ llDbPath, databaseUrl }, telling.execArgv);
    await sources.run(one);
    const started = telling.child().started.flat().join(' ');
    expect(started).toContain('source-process.ts');
    expect(started).not.toMatch(/hunter2|postgres:/);
    await sources.close();
  });

  it('closing does not wait for a query that hangs', async () => {
    const sources = isolatedSources({ llDbPath }, TSX_ARGV);
    await sources.run({ source: 'll-db', query: 'select 1', at: 0 });
    const hanging = sources.run({ source: 'll-db', query: ENDLESS_SQL, at: 0 });
    const closed = expect(hanging).rejects.toThrow(/were closed/);
    const started = performance.now();
    await sources.close();
    expect(performance.now() - started).toBeLessThan(5_000);
    await closed;
  });

  it('the runner itself logs everything and ends with 0 when its first query never ends', async () => {
    const trackerPath = join(dir, 'tracker.yaml');
    const hangs = (id: string, source: string, query: string) =>
      `${BASE_ROW.replace('OC-001', id)}    auto_covers: all
    auto:
      - {name: n, source: ${source}, query: '${query}', expect: {max: 0}}
`;
    writeFileSync(
      trackerPath,
      yamlRow(
        hangs('OC-001', 'll-db', ENDLESS_SQL) +
          hangs('OC-002', 'app-db', 'select 1') +
          hangs('OC-003', 'loki', 'x'),
      ),
    );
    const script = fileURLToPath(new URL('../src/scripts/owed-checks.ts', import.meta.url));
    const started = performance.now();
    const runner = spawn(
      process.execPath,
      // 2026-10-08T00:00Z starts at the first of three rows.
      [...TSX_ARGV, script, `--tracker=${trackerPath}`, '--budget=2', '--now=2026-10-08T00:00:00Z'],
      {
        env: {
          ...process.env,
          LL_DB_PATH: llDbPath,
          LOKI_URL: `http://127.0.0.1:${port}`,
          OWED_CHECKS_DATABASE_URL: `postgres://u:p@127.0.0.1:${port}/d`,
        },
        stdio: ['ignore', 'pipe', 'inherit'],
        detached: true, // a group of its own, so that a runner that hangs can be killed with its child
      },
    );
    const giveUp = setTimeout(() => process.kill(-runner.pid!, 'SIGKILL'), 15_000);
    let out = '';
    runner.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
    const code = await new Promise((resolve) => runner.on('close', resolve));
    clearTimeout(giveUp);
    const took = performance.now() - started;
    const lines = out
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines.map((l) => [l.msg, l.id ?? null])).toEqual([
      ['owed_check', 'OC-001'],
      ['owed_check', 'OC-002'],
      ['owed_check', 'OC-003'],
      ...['OC-001', 'OC-002', 'OC-003'].flatMap((id) => [
        ['owed_check_result', id],
        ['owed_check_verdict', id],
      ]),
      ['owed_checks_run', null],
    ]);
    expect(lines.at(-1)).toMatchObject({ overdue: 3, notRun: 3, verdicts: { not_run: 3 } });
    expect(code).toBe(0); // it would never end if the query ran in the runner's own process
    expect(took).toBeGreaterThan(1_900);
    expect(took).toBeLessThan(15_000);
  }, 30_000);
});

describe('arguments', () => {
  it('reads the tracker location from the env and refuses unknown flags', () => {
    const a = parseOwedChecksArgs(['--no-data', '--now=2026-10-07T00:00:00Z'], {
      OWED_CHECKS_URL: 'https://x/y.yaml',
    });
    expect(a).toMatchObject({
      tracker: 'https://x/y.yaml',
      noData: true,
      now: Date.parse('2026-10-07T00:00:00Z'),
    });
    expect(parseOwedChecksArgs(['--tracker=t.yaml', '--markdown=o.md'], {})).toMatchObject({
      tracker: 't.yaml',
      markdown: 'o.md',
    });
    expect(() => parseOwedChecksArgs(['--apply'], {})).toThrow(/unknown/);
    expect(parseOwedChecksArgs([], {}).budgetMs).toBe(QUERY_BUDGET_MS);
    expect(parseOwedChecksArgs(['--budget=5'], {}).budgetMs).toBe(5_000);
    expect(() => parseOwedChecksArgs(['--budget=0'], {})).toThrow(/malformed/);
  });
});

describe('app-db against a real Postgres', () => {
  let server: StartedPostgres;
  beforeAll(async () => {
    server = await startPostgres();
  }, 180_000);
  afterAll(async () => {
    await server?.stop();
  });

  async function dropRunnerConnections(): Promise<void> {
    const admin = new pg.Client({ connectionString: server.connectionString });
    await admin.connect();
    await admin.query(
      "select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'owed-checks'",
    );
    await admin.end();
    await new Promise((resolve) => setTimeout(resolve, 300));
  }

  it('reads in a read-only session, refuses a write, and survives a dropped connection', async () => {
    const db = await openAppDb(server.connectionString);
    expect(await db.query("select current_setting('transaction_read_only') as ro")).toEqual([
      { ro: 'on' },
    ]);
    await expect(db.query('create table t (a int)')).rejects.toThrow(/read-only transaction/);
    await dropRunnerConnections();
    expect(db.broken()).toBe(true);
    await expect(db.query('select 1')).rejects.toThrow(/connection lost/);
    await db.close().catch(() => {});

    const sources = createSources({ databaseUrl: server.connectionString });
    const one = { source: 'app-db' as const, query: 'select 1 as n', at: 0 };
    expect(await sources.run(one)).toEqual({ kind: 'rows', rows: [{ n: 1 }] });
    await dropRunnerConnections();
    expect(await sources.run(one)).toEqual({ kind: 'rows', rows: [{ n: 1 }] });
    await sources.close();
  });

  it('a query given up on time leaves a source that still works, dates and all', async () => {
    const sources = isolatedSources({ databaseUrl: server.connectionString }, TSX_ARGV);
    const day = {
      source: 'app-db' as const,
      query: "select timestamptz '2026-10-07 00:00Z' as day",
      at: 0,
    };
    const answer = { kind: 'rows', rows: [{ day: new Date('2026-10-07T00:00:00Z') }] };
    expect(await sources.run(day)).toEqual(answer);
    await expect(
      withTimeLimit(150, (signal) =>
        sources.run({ source: 'app-db', query: 'select pg_sleep(20)', at: 0 }, signal),
      ),
    ).rejects.toThrow(QueryTimeoutError);
    expect(await sources.run(day)).toEqual(answer);
    await sources.close();
  });
});
