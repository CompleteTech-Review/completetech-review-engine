import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const enabled =
  process.env['CTR_FIXTURE_TESTS'] === '1' || process.env['DB_TESTS_REQUIRED'] === '1';

describe.skipIf(!enabled)('stored admitted capture suggestion preview', () => {
  it('composes the stored capture and refuses authority revoked between reads without writes', async () => {
    const script = fileURLToPath(
      new URL('./support/stored-capture-suggestion.mjs', import.meta.url),
    );
    const result = await promisify(execFile)(process.execPath, ['--import', 'tsx', script], {
      env: { ...process.env },
      timeout: 120000,
      maxBuffer: 64000,
    });
    expect(result.stdout).toBe('stored capture suggestion preview passed\n');
    expect(result.stderr).toBe('');
  }, 125000);
});
