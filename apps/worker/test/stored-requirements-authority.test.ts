import { execFile } from 'node:child_process';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const enabled =
  process.env['CTR_FIXTURE_TESTS'] === '1' || process.env['DB_TESTS_REQUIRED'] === '1';

describe.skipIf(!enabled)(
  'stored linked requirements across installation authority changes',
  () => {
    it('blocks suspended creation, replays committed bytes without reload, and denies revoked reads', async () => {
      const script = fileURLToPath(
        new URL('./support/stored-requirements-authority.mjs', import.meta.url),
      );
      const result = await promisify(execFile)(process.execPath, ['--import', 'tsx', script], {
        cwd: fileURLToPath(new URL('..', import.meta.url)),
        env: { ...process.env },
        timeout: 120000,
        maxBuffer: 64000,
      });
      expect(result.stdout).toBe('stored requirements authority replay passed\n');
      expect(result.stderr).toBe('');
    }, 125000);
  },
);
