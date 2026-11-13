import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const enabled = Boolean(process.env['CTR_FIXTURE_TESTS'] || process.env['DB_TESTS_REQUIRED']);
describe.skipIf(!enabled)('actual evaluation CLI and tenant evidence store', () => {
  it('executes real cases, commits evidence and safely replays across the CLI boundary', async () => {
    const script = fileURLToPath(new URL('./support/evaluation-owned.mjs', import.meta.url));
    const result = await promisify(execFile)(process.execPath, ['--import', 'tsx', script], {
      env: { ...process.env },
      timeout: 120000,
      maxBuffer: 64000,
    });
    expect(result.stdout).toBe('owned evaluation integration passed\n');
    expect(result.stderr).toBe('');
  }, 125000);
});
