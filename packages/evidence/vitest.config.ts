import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    // Large evidence fixtures share CPU and memory; keep file workers from competing.
    fileParallelism: false,
  },
});
