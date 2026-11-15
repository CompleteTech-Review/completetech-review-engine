import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);

describe.skipIf(!enabled)('GitHub identity, PostgreSQL sessions and audited HTTP reads', () => {
  it('joins actual protocol, restricted stores and API lifecycle without trusting tenant claims', async () => {
    const script = fileURLToPath(new URL('./support/identity-owned.mjs', import.meta.url));
    const result = await promisify(execFile)(process.execPath, ['--import', 'tsx', script], {
      timeout: 55_000,
      maxBuffer: 32_768,
      env: { ...process.env, NODE_ENV: 'test' },
    });
    expect(result.stdout.trim()).toBe(
      'identity integration: protocol, sessions, isolation and audit verified',
    );
    expect(result.stderr).toBe('');
  }, 60_000);

  it('serves the compiled entry point with its real private mounted configuration', async () => {
    const script = fileURLToPath(
      new URL('./support/identity-entrypoint-owned.mjs', import.meta.url),
    );
    const result = await promisify(execFile)(process.execPath, ['--import', 'tsx', script], {
      timeout: 55_000,
      maxBuffer: 32_768,
      env: { ...process.env, NODE_ENV: 'test' },
    });
    expect(result.stdout.trim()).toBe(
      'identity entrypoint: compiled server, sessions, audited read and shutdown verified',
    );
    expect(result.stderr).toBe('');
  }, 60_000);
});
