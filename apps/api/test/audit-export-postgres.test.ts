import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);

describe.skipIf(!enabled)('tenant audit export with owned PostgreSQL', () => {
  it('exports the independently ordered tenant rows across real keyset pages', async () => {
    const script = fileURLToPath(new URL('./support/audit-export-owned.mjs', import.meta.url));
    const result = await promisify(execFile)(process.execPath, ['--import', 'tsx', script], {
      timeout: 60_000,
      maxBuffer: 32_768,
      env: { ...process.env, NODE_ENV: 'test' },
    });
    expect(result.stdout).toContain('2 pages, 214 rows, filters, truncation, denial and failure');
    expect(result.stderr).toBe('');
  }, 65_000);
});
