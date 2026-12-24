import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const enabled =
  process.env['CTR_FIXTURE_TESTS'] === '1' || process.env['DB_TESTS_REQUIRED'] === '1';

describe.skipIf(!enabled)('actual GitHub capture, snapshot admission and mock worker join', () => {
  it('records base Git attributes and a replayable score for an admitted capture', async () => {
    const script = fileURLToPath(
      new URL('./support/admitted-file-analysis-owned.mjs', import.meta.url),
    );
    const result = await promisify(execFile)(process.execPath, ['--import', 'tsx', script], {
      env: { ...process.env },
      timeout: 120000,
      maxBuffer: 64000,
    });
    expect(result.stdout).toBe('admitted file analysis passed\n');
    expect(result.stderr).toBe('');
  }, 125000);

  it('acquires over loopback, commits checked tenant state and executes/replays real evidence', async () => {
    const script = fileURLToPath(
      new URL('./support/snapshot-admission-owned.mjs', import.meta.url),
    );
    const result = await promisify(execFile)(process.execPath, ['--import', 'tsx', script], {
      env: { ...process.env },
      timeout: 120000,
      maxBuffer: 64000,
    });
    expect(result.stdout).toBe('owned snapshot admission and worker integration passed\n');
    expect(result.stderr).toBe('');
  }, 125000);
});
