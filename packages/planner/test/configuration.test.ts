import { chmod, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parsePlannerConfiguration, readPlannerFile } from '../src/configuration.js';

const configuration = {
  tenantId: '11111111-1111-1111-1111-111111111111',
  databaseUrl: 'postgresql://service:synthetic@127.0.0.1/ctr',
  databaseSchema: 'ctr_test',
  plannerWrites: false,
};
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('trusted planner configuration', () => {
  it('accepts only the explicit tenant/database/comment-only contract', () => {
    const value = parsePlannerConfiguration(JSON.stringify(configuration));
    expect(value).toEqual(configuration);
    expect(Object.isFrozen(value)).toBe(true);
  });
  it.each([
    { ...configuration, plannerWrites: true },
    { ...configuration, databaseSchema: 'public;SELECT 1' },
    { ...configuration, tenantId: 'untrusted' },
    { ...configuration, databaseUrl: 'https://example.invalid/db' },
    { ...configuration, databaseUrl: 'postgresql://localhost/' },
    { ...configuration, origin: 'https://example.invalid' },
    { ...configuration, databaseUrl: 'postgresql://localhost/db\nsecret' },
    [],
    null,
  ])('rejects unsafe or unsupported configuration without echoing it', (value) => {
    expect(() => parsePlannerConfiguration(JSON.stringify(value))).toThrow(
      'Planner configuration unavailable',
    );
  });
  it('redacts malformed input and refuses oversized input', () => {
    expect(() => parsePlannerConfiguration('{"token":"SYNTHETIC_SECRET')).toThrow(
      'Planner configuration unavailable',
    );
    expect(() => parsePlannerConfiguration(' '.repeat(16385))).toThrow(
      'Planner configuration unavailable',
    );
  });
  it('reads a bounded private regular file and rejects public, linked, malformed or oversized data', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ctr-planner-file-'));
    roots.push(root);
    const path = join(root, 'configuration.json');
    await writeFile(path, JSON.stringify(configuration), { mode: 0o600 });
    expect(parsePlannerConfiguration(await readPlannerFile(path, 16384, true))).toEqual(
      configuration,
    );
    await chmod(path, 0o644);
    await expect(readPlannerFile(path, 16384, true)).rejects.toThrow(
      'Planner configuration unavailable',
    );
    await chmod(path, 0o600);
    const link = join(root, 'linked.json');
    await symlink(path, link);
    await expect(readPlannerFile(link, 16384, true)).rejects.toThrow(
      'Planner configuration unavailable',
    );
    await expect(readPlannerFile(root, 16384, true)).rejects.toThrow(
      'Planner configuration unavailable',
    );
    await writeFile(path, Buffer.from([0xff]));
    await expect(readPlannerFile(path, 16384, true)).rejects.toThrow(
      'Planner configuration unavailable',
    );
    await writeFile(path, 'a'.repeat(33));
    await expect(readPlannerFile(path, 32, false)).rejects.toThrow(
      'Planner configuration unavailable',
    );
  });
});
