// DESIGN-053 D-09 B2 — the time budget of one owed-check pass: how long the pass may still ask, and a limit around one
// query that holds even when the query never settles.

/** The queries of a pass end this long after the process started. The Job is killed at 180 s (haynes-ops cronjob.yaml). */
export const QUERY_BUDGET_MS = 120_000;

export interface Budget {
  /** Milliseconds until the queries must have ended; 0 or less when the time is spent. */
  left(): number;
}

/**
 * A budget on a clock that counts from the start of the process. `performance.now()` is that clock in Node, and it is
 * monotonic, so reading the tracker counts and a clock correction does not.
 */
export function createBudget(
  totalMs: number = QUERY_BUDGET_MS,
  sinceStart: () => number = () => performance.now(),
): Budget {
  return { left: () => totalMs - sinceStart() };
}

/** A query did not answer within the time it got. */
export class QueryTimeoutError extends Error {
  constructor(ms: number) {
    super(`no answer within ${Math.round(ms / 100) / 10} s`);
    this.name = 'QueryTimeoutError';
  }
}

/**
 * Wait for `work` at most `ms`. It rejects with a QueryTimeoutError on time whether or not the work honours the signal,
 * and only then aborts it, so the caller always sees the timeout and not what the abort caused.
 */
export async function withTimeLimit<T>(
  ms: number,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new QueryTimeoutError(ms));
      controller.abort();
    }, ms);
  });
  try {
    return await Promise.race([work(controller.signal), expired]);
  } finally {
    clearTimeout(timer);
  }
}
