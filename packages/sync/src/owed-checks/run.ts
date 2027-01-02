// DESIGN-053 D-04 / D-05 / D-09 — one pass of the owed-check runner over the tracker at an instant. First it logs one
// `owed_check` line per pending row (its timing), before any query, so that a slow source cannot hide an overdue row.
// Then it asks the automated checks, within a time budget and starting at another row every hour, and logs one
// `owed_check_result` line per check and one `owed_check_verdict` line per pending row. `owed_checks_run` closes the
// pass and names the rows a person or agent can act on. The haynes-ops Loki rules alert on those lines (D-06). It never
// writes to a source, and it never edits the tracker: a person or agent records the result there.
import type { SyncLogger } from '../logger';
import { QueryTimeoutError, withTimeLimit, type Budget } from './budget';
import {
  addUp,
  checkSince,
  combineResults,
  judge,
  planQueries,
  rotateForPass,
  rowTiming,
  type AutoVerdict,
  type CheckResult,
  type Observation,
  type PlannedQuery,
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
}

export interface RunSummary {
  rows: number;
  pending: number;
  overdue: number;
  /** Rows with at least one check that was really asked (`CheckOutcome.asked`). */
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

interface CheckOutcome {
  result: CheckResult;
  /**
   * The source was asked and had its time to answer, or to fail. Not so for a check that waits for its `at` or its
   * start, for one whose period is refused before the query, and for `not_run`.
   */
  asked: boolean;
}

/** Ask one check's queries, one at a time, each within its own limit and the time that is left. */
async function observe(
  check: OwedAutoCheck,
  queries: readonly PlannedQuery[],
  opts: DataRun,
): Promise<Observation> {
  const answers: Observation[] = [];
  for (const planned of queries) {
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
  return addUp(answers);
}

/** Run one automated check and log its `owed_check_result`. */
async function runCheck(
  row: OwedCheckRow,
  check: OwedAutoCheck,
  opts: DataRun,
): Promise<CheckOutcome> {
  let asked = false;
  const report = (result: CheckResult, fields: Record<string, unknown>): CheckOutcome => {
    opts.log.info('owed_check_result', {
      id: row.id,
      check: check.name,
      source: check.source,
      result,
      ...fields,
    });
    return { result, asked: asked && result !== 'not_run' };
  };
  const at = check.at ? Date.parse(check.at) : opts.now;
  if (at > opts.now) return report('wait', { unmet: [`evaluates at ${check.at}`] });
  // Before its start there is nothing to count, and 0 would read as a result. (No real date at all: planQueries throws.)
  const start = check.query.includes('$SINCE') ? checkSince(row, check) : at;
  if (start > at)
    return report('wait', { unmet: [`counts from ${new Date(start).toISOString()}`] });
  try {
    const queries = planQueries(row, check, at, opts.now);
    asked = true;
    const j = judge(check, await observe(check, queries, opts));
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
    const outcomes: CheckOutcome[] = [];
    for (const check of row.auto ?? []) {
      outcomes.push(await runCheck(row, check, { ...opts, sources: opts.sources! }));
    }
    notRun += outcomes.filter((o) => o.result === 'not_run').length;
    if (outcomes.some((o) => o.asked)) evaluated += 1;
    settle(row, combineResults(outcomes.map((o) => o.result)));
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
