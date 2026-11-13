import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);

describe.skipIf(!enabled)('authorization with separate real database roles over HTTP', () => {
  it('commits tenant/global decisions before effects and fails closed when the store closes', async () => {
    const script = fileURLToPath(new URL('./support/authorization-owned.mjs', import.meta.url));
    const result = await promisify(execFile)(process.execPath, ['--import', 'tsx', script], {
      timeout: 45_000,
      maxBuffer: 32_768,
      env: { ...process.env, NODE_ENV: 'test' },
    });
    expect(result.stdout).toContain('1 effect, 4 tenant decisions, 1 unresolved denial');
    expect(result.stderr).toBe('');
  }, 50_000);
});
