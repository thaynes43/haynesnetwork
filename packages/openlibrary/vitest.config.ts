import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['__tests__/**/*.test.ts'],
    // Injected fetch fixtures only; never calls Open Library.
  },
});
