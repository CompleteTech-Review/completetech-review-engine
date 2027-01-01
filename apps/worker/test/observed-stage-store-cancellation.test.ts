import process from 'node:process';
import { URL } from 'node:url';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const enabled = process.env.CTR_FIXTURE_TESTS === '1' || process.env.DB_TESTS_REQUIRED === '1';
describe.skipIf(!enabled)('observed stage cancellation against restricted PostgreSQL', () => {
  it('rolls back cancellation in stage two, cleans late work, and retries without duplicate evidence', async () => {
    const script = fileURLToPath(
      new URL('./support/observed-stage-store-cancellation.mjs', import.meta.url),
    );
    const result = await promisify(execFile)(process.execPath, ['--import', 'tsx', script], {
      env: { ...process.env },
      timeout: 120000,
      maxBuffer: 64000,
    });
    expect(result.stdout).toContain('owned observed stage cancellation integration passed');
    expect(result.stderr).toBe('');
  }, 125000);
});
