import { mkdtemp, writeFile, chmod, symlink, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readInstallationConfiguration } from '../src/configuration.js';

const valid = {
  app: 'review',
  clientId: 'Iv1.synthetic',
  privateKeyPath: '/private/app.pem',
  databaseUrl: 'postgres://operator:private-synthetic-password@localhost/ctr',
  schema: 'public',
};
let root: string;
let path: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'installation-config-'));
  path = join(root, 'config.json');
  await writeFile(path, JSON.stringify(valid), { mode: 0o600 });
});
afterEach(async () => rm(root, { recursive: true, force: true }));

describe('private installation configuration', () => {
  it('reads only the exact private mounted configuration contract', async () => {
    const result = await readInstallationConfiguration(path);
    expect(result).toEqual(valid);
    expect(Object.isFrozen(result)).toBe(true);
  });

  it('binds an optional webhook secret file to the private operator profile', async () => {
    const configured = { ...valid, webhookSecretPath: '/private/hook' };
    await writeFile(path, JSON.stringify(configured));
    expect(await readInstallationConfiguration(path)).toEqual(configured);
  });

  it.each([0o640, 0o604, 0o666])('refuses file permission mode %s', async (mode) => {
    await chmod(path, mode);
    await expect(readInstallationConfiguration(path)).rejects.toThrow(
      'Installation reconciliation configuration unavailable',
    );
  });

  it('refuses a final-component symlink even when its target is private', async () => {
    const link = join(root, 'link.json');
    await symlink(path, link);
    await expect(readInstallationConfiguration(link)).rejects.toThrow();
  });

  it('refuses nonregular files without attempting an unbounded read', async () => {
    await expect(readInstallationConfiguration(root)).rejects.toThrow();
  });

  it('never reflects parse errors or credential values', async () => {
    await writeFile(path, '{"private-synthetic-password":broken');
    const pending = readInstallationConfiguration(path);
    await expect(pending).rejects.toThrow('Installation reconciliation configuration unavailable');
    await expect(pending).rejects.not.toThrow('private-synthetic-password');
  });

  it('refuses an oversized file before JSON parsing', async () => {
    await writeFile(path, ' '.repeat(16_385));
    await expect(readInstallationConfiguration(path)).rejects.toThrow();
  });

  it.each([
    { ...valid, app: 'other' },
    { ...valid, webhookSecretPath: null },
    { ...valid, webhookSecretPath: 'untrusted-relative-path' },
    { ...valid, webhookSecretPath: '/private/hook', unexpected: true },
    { ...valid, schema: 'public;private' },
    { ...valid, privateKeyPath: 'relative.pem' },
    { ...valid, databaseUrl: 'https://example.invalid/secret' },
    { ...valid, databaseUrl: 'postgres://localhost/ctr' },
    { ...valid, githubOrigin: 'http://example.invalid' },
    { ...valid, appToken: 'synthetic-credential' },
  ])('refuses malformed or ambient configuration %j', async (value) => {
    await writeFile(path, JSON.stringify(value));
    await expect(readInstallationConfiguration(path)).rejects.toThrow();
  });
});
