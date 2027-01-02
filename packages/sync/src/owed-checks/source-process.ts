// DESIGN-053 D-09 B2 — the child side of `isolatedSources`: it holds the connections, answers one query at a time over
// the IPC channel, and ends when the channel closes. It logs nothing. Its parent may kill it at any moment; every source
// is read-only, so there is nothing to leave half done.
import type { FromChild, ToChild } from './isolated-sources';
import { createSources, type Sources } from './sources';

let sources: Sources | null = null;

async function answer(message: Extract<ToChild, { kind: 'query' }>): Promise<FromChild> {
  try {
    if (!sources) throw new Error('the query process has no source configuration');
    return { id: message.id, observation: await sources.run(message.req) };
  } catch (error) {
    return { id: message.id, error: error instanceof Error ? error.message : String(error) };
  }
}

process.on('message', (raw) => {
  const message = raw as ToChild;
  if (message.kind === 'config') {
    sources = createSources(message.config);
    return;
  }
  void answer(message).then((reply) => process.send?.(reply));
});

process.on('disconnect', () => {
  const end = () => process.exit(0);
  void (sources?.close() ?? Promise.resolve()).then(end, end);
});
