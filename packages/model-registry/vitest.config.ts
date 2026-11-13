import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@ctr/core': fileURLToPath(new URL('../core/src/index.ts', import.meta.url)),
      '@ctr/db': fileURLToPath(new URL('../db/src/index.ts', import.meta.url)),
      '@ctr/provider-runtime': fileURLToPath(
        new URL('../provider-runtime/src/index.ts', import.meta.url),
      ),
      '@ctr/review': fileURLToPath(new URL('../review/src/index.ts', import.meta.url)),
    },
  },
  test: { environment: 'node', include: ['test/**/*.test.ts'] },
});
