import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const enabled = process.env['CTR_REGISTRY_DATABASE_TESTS'] === '1';

describe.skipIf(!enabled)('registry operator with an owned real PostgreSQL role', () => {
  it('persists and replays an owned synthetic router stage', async () => {
    const script = fileURLToPath(new URL('./support/router-stage-owned.mjs', import.meta.url));
    const result = await promisify(execFile)(process.execPath, ['--import', 'tsx', script], {
      timeout: 100_000,
      maxBuffer: 32_768,
      env: { ...process.env, NODE_ENV: 'test' },
    });
    expect(result.stdout).toBe(
      'router stage: owned snapshot, registry, routing receipt, replay and conflict verified\n',
    );
    expect(result.stderr).toBe('');
  }, 110_000);

  it('registers, reads, probes and invokes exact models while rejecting unauthorized or unusable selections', async () => {
    const script = fileURLToPath(new URL('./support/operator-owned.mjs', import.meta.url));
    const result = await promisify(execFile)(process.execPath, ['--import', 'tsx', script], {
      timeout: 100_000,
      maxBuffer: 32_768,
      env: { ...process.env, NODE_ENV: 'test' },
    });
    expect(result.stdout).toBe(
      'registry CLI: persisted versions, tenant isolation, mock and managed adapter paths, three owned HTTP requests and revoked-review denial verified\n',
    );
    expect(result.stderr).toBe('');
  }, 110_000);
});
