// DESIGN-053 D-09 B2 — the runner's sources, in a child process that can be killed. A SQLite query that never ends
// blocks Node's main thread, so no timer fires. A worker thread would not help: `process.exit()` waits for a worker
// inside SQLite, and for a pool thread inside a file call (both measured 2027-01-02; a DNS lookup uses that pool too).
// Killing a child does, for every source alike: a connect that never returns, a Postgres query, a fetch, SQLite, and a
// file test on a share that does not answer.
import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { Observation } from './evaluate';
import type { QueryRequest, SourceConfig, Sources } from './sources';

/** What the child is told: once what the sources are, then one request at a time. */
export type ToChild =
  | { kind: 'config'; config: IsolatedSourceConfig }
  | { kind: 'query'; id: number; req: QueryRequest };
export type FromChild = { id: number; observation: Observation } | { id: number; error: string };

/** A fetch function cannot be sent to another process. */
export type IsolatedSourceConfig = Omit<SourceConfig, 'fetchImpl'>;

/** How long the child gets to close its connections before it is killed. */
const CLOSE_GRACE_MS = 1_000;

interface Pending {
  id: number;
  resolve(o: Observation): void;
  reject(error: Error): void;
}

/**
 * Sources whose queries run in a child process, started on the first query. When `signal` aborts, the child is killed
 * and the next query starts a new one, so nothing of an abandoned query is left. One query at a time.
 *
 * `execArgv` is for tests; by default the child gets this process's own, which under `tsx` carries the TypeScript loader.
 */
export function isolatedSources(
  config: IsolatedSourceConfig,
  execArgv: string[] = process.execArgv,
): Sources {
  let child: ChildProcess | null = null;
  let pending: Pending | null = null;
  let lastId = 0;

  /** Give up on the query that runs now, and on the child that runs it. */
  function fail(error: Error): void {
    child?.kill('SIGKILL');
    child = null;
    pending?.reject(error);
    pending = null;
  }

  function start(): ChildProcess {
    const started = fork(fileURLToPath(new URL('./source-process.ts', import.meta.url)), [], {
      execArgv,
      // Keeps dates, big numbers and bytes of a database row as they are.
      serialization: 'advanced',
      // The pod's stdout is the runner's log lines only.
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
    const ended = (why: string) => {
      if (child !== started) return;
      child = null;
      pending?.reject(new Error(`the query process ended (${why})`));
      pending = null;
    };
    started.on('error', (error) => ended(error.message));
    started.on('exit', (code, signal) => ended(signal ?? `exit code ${code}`));
    started.on('message', (message) => {
      const answer = message as FromChild;
      if (pending?.id !== answer.id) return;
      if ('error' in answer) pending.reject(new Error(answer.error));
      else pending.resolve(answer.observation);
      pending = null;
    });
    started.send({ kind: 'config', config } satisfies ToChild);
    return started;
  }

  return {
    async run(req, signal) {
      if (pending) throw new Error('one query at a time');
      signal?.throwIfAborted();
      child ??= start();
      const target = child;
      const id = ++lastId;
      return new Promise<Observation>((resolve, reject) => {
        pending = { id, resolve, reject };
        // In the abort itself, not after it: the next query must never meet the child of this one.
        signal?.addEventListener('abort', () => fail(new Error('abandoned')), { once: true });
        target.send({ kind: 'query', id, req } satisfies ToChild, (error) => {
          if (error && pending?.id === id) fail(error);
        });
      });
    },
    async close() {
      const closing = child;
      child = null;
      if (!closing) return;
      if (closing.connected) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, CLOSE_GRACE_MS);
          closing.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
          closing.disconnect(); // source-process.ts closes its sources and exits
        });
      }
      closing.kill('SIGKILL');
      pending?.reject(new Error('the sources were closed'));
      pending = null;
    },
  };
}
