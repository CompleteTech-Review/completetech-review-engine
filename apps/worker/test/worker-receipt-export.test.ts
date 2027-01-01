import process from 'node:process';
import { URL } from 'node:url';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const enabled = process.env.CTR_FIXTURE_TESTS === '1' || process.env.DB_TESTS_REQUIRED === '1';

describe.skipIf(!enabled)('worker receipt to OTLP export', () => {
  it('matches persisted completion, replay and rollback receipts with serialized telemetry', async () => {
    const script = fileURLToPath(new URL('./support/worker-receipt-export.mjs', import.meta.url));
    const result = await promisify(execFile)(process.execPath, ['--import', 'tsx', script], {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      env: { ...process.env },
      timeout: 120000,
      maxBuffer: 64000,
    });
    expect(result.stdout).toContain('owned worker receipt export integration passed');
    expect(result.stderr).toBe('');
  }, 125000);
});
