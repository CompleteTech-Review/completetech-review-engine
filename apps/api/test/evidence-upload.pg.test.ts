import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);

describe.skipIf(!enabled)('signed evidence uploads with real PostgreSQL admission', () => {
  it('enforces binding, replay and per-installation quota before real runtime ingestion', async () => {
    const script = fileURLToPath(new URL('./support/upload-admission-owned.mjs', import.meta.url));
    const result = await promisify(execFile)(process.execPath, ['--import', 'tsx', script], {
      timeout: 90_000,
      maxBuffer: 32_768,
      env: { ...process.env, NODE_ENV: 'test' },
    });
    expect(result.stdout).toContain(
      'signed admission, head matrix, revocation, suspension, mismatch, replay, per-installation quota isolation and 121 encrypted artifacts',
    );
    expect(result.stderr).toBe('');
  }, 100_000);
});
