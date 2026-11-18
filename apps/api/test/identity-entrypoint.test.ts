import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { identityBundleArgument } from '../src/serve-identity.js';

describe('identity server entry point', () => {
  it('requires only an explicit mounted configuration path', () => {
    expect(identityBundleArgument(['--configuration', '/run/secrets/identity.json'])).toBe(
      '/run/secrets/identity.json',
    );
    for (const args of [
      [],
      ['--configuration'],
      ['--token', 'private'],
      ['--configuration', ''],
      ['--configuration', '/bundle', 'extra'],
    ])
      expect(() => identityBundleArgument(args)).toThrow('Identity server configuration required');
  });

  // Give the cold child its full 10-second limit plus time for Vitest to report the result.
  it('fails before any service setup without reflecting secret-looking arguments', async () => {
    const script = fileURLToPath(new URL('../src/serve-identity.ts', import.meta.url));
    const error = await promisify(execFile)(
      process.execPath,
      ['--import', 'tsx', script, '--token', 'synthetic-private-token'],
      {
        timeout: 10_000,
        maxBuffer: 4096,
        env: { ...process.env, NODE_ENV: 'test' },
      },
    ).catch((failure: unknown) => failure);
    expect(error).toMatchObject({ code: 1, stdout: '', stderr: 'Identity server unavailable\n' });
  }, 12_000);
});
