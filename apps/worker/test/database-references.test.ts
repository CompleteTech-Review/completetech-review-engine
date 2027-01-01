import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveWorkerDatabaseReferences } from '../src/database-references.js';

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'worker-db-ref-'));
  directories.push(directory);
  return directory;
}

describe('worker database references', () => {
  it('resolves only the required role into a private snapshot without changing either environment', async () => {
    const directory = await fixture();
    const path = join(directory, 'mock');
    await writeFile(path, 'postgres://fixture:fixture@127.0.0.1/ctr');
    const environment: NodeJS.ProcessEnv = {
      CTR_WORKER_DATABASE_REFERENCE_MODE: 'files',
      CTR_MOCK_TENANT_DATABASE_URL_FILE: path,
      CTR_MOCK_TENANT_ID: 'synthetic-tenant',
    };
    const processBefore = { ...process.env };
    const before = { ...environment };
    const snapshot = await resolveWorkerDatabaseReferences(environment, [
      'CTR_MOCK_TENANT_DATABASE_URL',
    ]);
    expect(snapshot.CTR_MOCK_TENANT_DATABASE_URL).toBe('postgres://fixture:fixture@127.0.0.1/ctr');
    expect(snapshot).not.toBe(environment);
    expect(environment).toEqual(before);
    expect(process.env).toEqual(processBefore);
  });

  it('preserves legacy values when mode is absent and rejects mixed, missing, invalid and oversized files privately', async () => {
    const directory = await fixture();
    const path = join(directory, 'reference');
    const legacy = { CTR_MOCK_TENANT_DATABASE_URL: 'postgres://fixture@127.0.0.1/ctr' };
    expect(await resolveWorkerDatabaseReferences(legacy, ['CTR_MOCK_TENANT_DATABASE_URL'])).toEqual(
      legacy,
    );
    const base: NodeJS.ProcessEnv = { CTR_WORKER_DATABASE_REFERENCE_MODE: 'files' };
    const candidates: NodeJS.ProcessEnv[] = [
      { ...base },
      {
        ...base,
        CTR_MOCK_TENANT_DATABASE_URL: 'private-inline-marker',
        CTR_MOCK_TENANT_DATABASE_URL_FILE: path,
      },
      { ...base, CTR_MOCK_TENANT_DATABASE_URL_FILE: join(directory, 'missing') },
      { ...base, CTR_WORKER_DATABASE_REFERENCE_MODE: 'invalid' },
    ];
    await writeFile(path, Buffer.from([0xff]));
    candidates.push({ ...base, CTR_MOCK_TENANT_DATABASE_URL_FILE: path });
    await writeFile(path, 'x'.repeat(4097));
    candidates.push({ ...base, CTR_MOCK_TENANT_DATABASE_URL_FILE: path });
    for (const candidate of candidates) {
      await expect(
        resolveWorkerDatabaseReferences(candidate, ['CTR_MOCK_TENANT_DATABASE_URL']),
      ).rejects.toThrow('Invalid worker database references');
    }
  });

  it('does not allow an entrypoint to resolve a different role', async () => {
    const directory = await fixture();
    const path = join(directory, 'snapshot');
    await writeFile(path, 'synthetic');
    await expect(
      resolveWorkerDatabaseReferences(
        {
          CTR_WORKER_DATABASE_REFERENCE_MODE: 'files',
          CTR_SNAPSHOT_TENANT_DATABASE_URL_FILE: path,
        },
        ['CTR_MOCK_TENANT_DATABASE_URL'],
      ),
    ).rejects.toThrow('Invalid worker database references');
  });
});
