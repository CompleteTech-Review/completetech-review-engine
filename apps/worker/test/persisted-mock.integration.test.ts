import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const enabled =
  process.env['CTR_FIXTURE_TESTS'] === '1' || process.env['DB_TESTS_REQUIRED'] === '1';

describe.skipIf(!enabled)(
  'actual mock worker execution and CLI with owned PostgreSQL credentials',
  () => {
    it('commits pipeline evidence, replays and rejects head/authority/persistence failures', async () => {
      const script = fileURLToPath(new URL('./support/mock-execution-owned.mjs', import.meta.url));
      const result = await promisify(execFile)(process.execPath, ['--import', 'tsx', script], {
        env: { ...process.env },
        timeout: 120000,
        maxBuffer: 64000,
      });
      expect(result.stdout).toContain('owned mock execution integration passed');
      expect(result.stderr).toBe('');
    }, 125000);
  },
);
