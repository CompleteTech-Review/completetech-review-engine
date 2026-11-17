import { execFile, type ExecFileException } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const execute = promisify(execFile);
const script = fileURLToPath(new URL('../src/operator.ts', import.meta.url));
const tenant = '11111111-1111-4111-8111-111111111111';
const secret = 'synthetic-operator-configuration-canary';

describe('registry operator input and failure boundaries without services', () => {
  let root: string;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'ctr-registry-input-'));
  });
  afterAll(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  async function rejectInput(path: string, missingCredentials = false): Promise<void> {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      DATABASE_URL: `postgresql://legacy:${secret}@127.0.0.1:1/unused`,
      REGISTRY_DATABASE_URL: `postgresql://operator:${secret}@127.0.0.1:1/unused`,
    };
    if (missingCredentials) delete env['REGISTRY_DATABASE_URL'];
    const result = await execute(
      process.execPath,
      ['--import', 'tsx', script, 'read', tenant, path],
      {
        timeout: 10_000,
        maxBuffer: 8192,
        env,
      },
    ).then(
      (value) => ({ code: 0, ...value }),
      (error: ExecFileException & { stdout?: string; stderr?: string }) => ({
        code: error.code,
        stdout: error.stdout ?? '',
        stderr: error.stderr ?? '',
      }),
    );
    expect(result.code).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('Registry operator failed; no success is recorded.\n');
    expect(result.stderr).not.toContain(secret);
  }

  it('rejects an oversized regular file before any database operation', async () => {
    const path = join(root, 'oversized.json');
    await writeFile(path, ' '.repeat(65_537));
    await rejectInput(path);
  }, 15_000);

  it('rejects malformed JSON without reflecting its sensitive content', async () => {
    const path = join(root, 'malformed.json');
    await writeFile(path, `{"value":"${secret}"`);
    await rejectInput(path);
  }, 15_000);

  it('rejects directories as input', async () => {
    await rejectInput(root);
  }, 15_000);

  it('does not fall back to a legacy database URL when operator credentials are absent', async () => {
    const path = join(root, 'reference.json');
    await writeFile(path, JSON.stringify({ modelId: tenant, modelVersion: 1 }));
    await rejectInput(path, true);
  }, 15_000);
});
