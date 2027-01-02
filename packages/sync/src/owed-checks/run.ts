// DESIGN-053 D-04 / D-05 / D-09 — one pass of the owed-check runner over the tracker at an instant. First it logs one
// `owed_check` line per pending row (its timing), before any query, so that a slow source cannot hide an overdue row.
// Then it asks the automated checks, within a time budget and starting at another row every hour, and logs one
// `owed_check_result` line per check and one `owed_check_verdict` line per pending row. `owed_checks_run` closes the
// pass and names the rows a person or agent can act on. The haynes-ops Loki rules alert on those lines (D-06). It never
// writes to a source, and it never edits the tracker: a person or agent records the result there.
import type { SyncLogger } from '../logger';
import { QueryTimeoutError, withTimeLimit, type Budget } from './budget';
import {
  combineResults,
  judge,
  planQueries,
  rotateForPass,
  rowTiming,
  type AutoVerdict,
  type CheckResult,
  type Observation,
  type RowReport,
} from './evaluate';
import type { Sources } from './sources';
import type { OwedAutoCheck, OwedCheckRow, OwedCheckSource, OwedCheckTracker } from './tracker';

export interface RunOptions {
  now: number;
  /** null: report timing only and run no automated check (the GitHub Action, which cannot reach the data). */
  sources: Sources | null;
  /** How long this pass may still ask its sources. */
  budget: Budget;
  log: SyncLogger;
  /** For the paths_exist condition when the source did not look itself; defaults to fs.existsSync. */
  pathExists?: (p: string) => boolean;
}

export interface RunSummary {
  rows: number;
  pending: number;
  overdue: number;
  /** Rows with at least one check that was asked. */
  evaluated: number;
  verdicts: Record<string, number>;
  /** Checks this pass had no time for. */
  notRun: number;
  /** Rows that can be closed: the automated checks pass and cover the whole check. */
  closable: string[];
  /** Rows whose automated checks pass and whose manual part is left. */
  manualPartLeft: string[];
  reports: RowReport[];
}

/** The longest one query may take, connecting included. The budget can give it less, never more. */
export const QUERY_LIMIT_MS: Record<OwedCheckSource, number> = {
  'app-db': 30_000,
  'll-db': 30_000,
  loki: 60_000,
  prometheus: 60_000,
};

const ERROR_TEXT_MAX = 300;

/** The budget ended before this check had its answer. */
class NotRunError extends Error {}

type DataRun = RunOptions & { sources: Sources };

/** Ask one check's queries, one at a time, each within its own limit and the time that is left. */
async function observe(
  row: OwedCheckRow,
  check: OwedAutoCheck,
  at: number,
  opts: DataRun,
): Promise<Observation> {
  const answers: Observation[] = [];
  for (const planned of planQueries(row, check, at, opts.now)) {
    const left = opts.budget.left();
    if (left <= 0) throw new NotRunError('the time of this pass was spent');
    const limit = QUERY_LIMIT_MS[check.source];
    try {
      answers.push(
        await withTimeLimit(Math.min(limit, left), (signal) =>
          opts.sources.run(
            {
              source: check.source,
              ...planned,
              ...(check.expect.paths_exist ? { findMissingPaths: true } : {}),
            },
            signal,
          ),
        ),
      );
    } catch (error) {
      // Cut short by the budget, not slower than its own limit: that says nothing about the source.
      if (error instanceof QueryTimeoutError && left < limit) {
        throw new NotRunError('the time of this pass ended before the answer came');
      }
      throw error;
    }
  }
  const [first] = answers;
  if (answers.length === 1 && first) return first;
  // More than one query is a Loki count asked in windows (planQueries), so the numbers add up.
  return {
    kind: 'value',
    value: answers.reduce((sum, a) => sum + (a.kind === 'value' ? a.value : Number.NaN), 0),
  };
}

/** Run one automated check and log its `owed_check_result`. */
async function runCheck(
  row: OwedCheckRow,
  check: OwedAutoCheck,
  opts: DataRun,
): Promise<CheckResult> {
  const report = (result: CheckResult, fields: Record<string, unknown>): CheckResult => {
    opts.log.info('owed_check_result', {
      id: row.id,
      check: check.name,
      source: check.source,
      result,
      ...fields,
    });
    return result;
  };
  const at = check.at ? Date.parse(check.at) : opts.now;
  if (at > opts.now) return report('wait', { unmet: [`evaluates at ${check.at}`] });
  try {
    const j = judge(check, await observe(row, check, at, opts), opts.pathExists);
    return report(j.result, { unmet: j.unmet, observed: j.observed });
  } catch (error) {
    if (error instanceof NotRunError) return report('not_run', { reason: error.message });
    const message = error instanceof Error ? error.message : String(error);
    return report('error', { error: message.slice(0, ERROR_TEXT_MAX) });
  }
}

export async function runOwedChecks(
  tracker: OwedCheckTracker,
  opts: RunOptions,
): Promise<RunSummary> {
  const rows = tracker.checks.map((row) => ({ row, timing: rowTiming(row, opts.now) }));
  const pending = rows.filter(({ row }) => row.status === 'pending');
  const timingFields = ({ row, timing }: (typeof rows)[number]): Omit<RowReport, 'auto'> => ({
    id: row.id,
    ...(row.legacy ? { legacy: row.legacy } : {}),
    title: row.title,
    owner: row.owner,
    status: row.status,
    due: row.due,
    overdue: timing.overdue,
    overdueHours: timing.overdueHours,
  });

  // D-09 B1: before the first query. OwedCheckOverdue reads this line.
  for (const entry of pending) opts.log.info('owed_check', { ...timingFields(entry) });

  const verdictOf = new Map<string, AutoVerdict>();
  const settle = (row: OwedCheckRow, verdict: AutoVerdict): void => {
    verdictOf.set(row.id, verdict);
    if (row.status !== 'pending') return;
    opts.log.info('owed_check_verdict', {
      id: row.id,
      auto: verdict,
      autoCovers: row.auto_covers ?? null,
    });
  };

  const due: OwedCheckRow[] = [];
  for (const { row, timing } of rows) {
    if (timing.idleVerdict) settle(row, timing.idleVerdict);
    else if (!opts.sources) settle(row, 'skipped');
    else due.push(row);
  }

  let evaluated = 0;
  let notRun = 0;
  for (const row of rotateForPass(due, opts.now)) {
    const results: CheckResult[] = [];
    for (const check of row.auto ?? []) {
      results.push(await runCheck(row, check, { ...opts, sources: opts.sources! }));
    }
    const unread = results.filter((r) => r === 'not_run').length;
    notRun += unread;
    if (unread < results.length) evaluated += 1;
    settle(row, combineResults(results));
  }

  const reports = rows.map((entry): RowReport => ({
    ...timingFields(entry),
    auto: verdictOf.get(entry.row.id)!,
  }));
  const verdicts: Record<string, number> = {};
  for (const r of reports) verdicts[r.auto] = (verdicts[r.auto] ?? 0) + 1;
  const passing = (covers: 'all' | 'part') =>
    rows
      .filter(({ row }) => verdictOf.get(row.id) === 'pass' && row.auto_covers === covers)
      .map(({ row }) => row.id);
  const summary = {
    rows: reports.length,
    pending: pending.length,
    overdue: reports.filter((r) => r.overdue).length,
    evaluated,
    verdicts,
    notRun,
    closable: passing('all'),
    manualPartLeft: passing('part'),
  };
  opts.log.info('owed_checks_run', summary);
  return { ...summary, reports };
}
