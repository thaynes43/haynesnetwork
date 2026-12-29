import { availableParallelism } from 'node:os';
import { expect, it, vi } from 'vitest';

vi.mock('node:os', () => ({ availableParallelism: vi.fn() }));

it.each([
  [1, 1],
  [2, 1],
  [4, 3],
  [16, 15],
])('uses %i available CPUs to set %i build workers', async (cpus, workers) => {
  vi.resetModules();
  vi.mocked(availableParallelism).mockReturnValue(cpus);

  const { default: nextConfig } = await import('../../next.config');

  expect(nextConfig.experimental?.cpus).toBe(workers);
});
