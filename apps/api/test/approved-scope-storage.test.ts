import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);

describe.skipIf(!enabled)('approved scope download with owned PostgreSQL storage', () => {
  it('downloads only the exact independently approved retained and sealed version', async () => {
    const script = fileURLToPath(new URL('./support/approved-scope-owned.mjs', import.meta.url));
    const result = await promisify(execFile)(process.execPath, ['--import', 'tsx', script], {
      timeout: 60_000,
      maxBuffer: 32_768,
      env: { ...process.env, NODE_ENV: 'test' },
    });
    expect(result.stdout).toContain('approved retained scope download passed');
    expect(result.stderr).toBe('');
  }, 70_000);
});
