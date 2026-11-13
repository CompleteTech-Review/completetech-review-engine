import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const enabled = process.env['CTR_PUBLISHER_INTEGRATION'] === '1';

describe.skipIf(!enabled)('actual worker receipt to durable publisher over HTTP', () => {
  it('reconciles uncertain sends without duplicate creates and preserves tenant/head authority', async () => {
    const script = fileURLToPath(new URL('./support/publisher-owned.mjs', import.meta.url));
    const result = await promisify(execFile)(process.execPath, ['--import', 'tsx', script], {
      timeout: 115_000,
      maxBuffer: 32_768,
      env: { ...process.env, NODE_ENV: 'test' },
    });
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain(
      'publisher joined: 10 actual worker receipts; 10 guarded scenarios',
    );
  }, 120_000);
});
