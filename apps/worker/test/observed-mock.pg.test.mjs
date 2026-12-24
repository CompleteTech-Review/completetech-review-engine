import process from 'node:process';
import { URL } from 'node:url';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const enabled = process.env.CTR_FIXTURE_TESTS === '1' || process.env.DB_TESTS_REQUIRED === '1';
describe.skipIf(!enabled)('observed mock worker with restricted PostgreSQL role', () => {
  it('persists actual observations atomically and verifies replay and tenant authority', async () => {
    const script = fileURLToPath(new URL('./support/observed-mock-owned.mjs', import.meta.url));
    const result = await promisify(execFile)(process.execPath, ['--import', 'tsx', script], {
      env: { ...process.env },
      timeout: 120000,
      maxBuffer: 64000,
    });
    expect(result.stdout).toContain('owned observed mock integration passed');
    expect(result.stderr).toBe('');
  }, 125000);
  it('runs the persisted CLI with a restricted catalog credential and verifies replay', async () => {
    const script = fileURLToPath(new URL('./support/observed-cli-owned.mjs', import.meta.url));
    const result = await promisify(execFile)(process.execPath, ['--import', 'tsx', script], {
      env: { ...process.env },
      timeout: 120000,
      maxBuffer: 64000,
    });
    expect(result.stdout).toContain('owned observed CLI integration passed');
    expect(result.stderr).toBe('');
  }, 125000);
});
