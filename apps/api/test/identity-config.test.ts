import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import {
  chmod,
  mkdir,
  mkdtemp,
  open,
  rm,
  symlink,
  writeFile,
  type FileHandle,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadIdentityConfiguration } from '../src/identity-config.js';

const directories = new Set<string>();
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    [...directories].map((directory) => rm(directory, { recursive: true, force: true })),
  );
  directories.clear();
});

function configuration() {
  return {
    publicOrigin: 'https://app.example.test',
    github: {
      clientId: 'Iv1.synthetic-client',
      clientSecret: 'synthetic-private-client-secret',
      appId: '123',
      namespace: 'review',
    },
    sessionKeys: {
      activeKeyId: 'current',
      keys: { current: randomBytes(32).toString('base64') },
    },
    database: {
      identityUrl: 'postgresql://identity:identity-password@localhost:5432/ctr',
      tenantAuditUrl: 'postgresql://audit:audit-password@localhost:5432/ctr',
      securityAuditUrl: 'postgresql://security:security-password@localhost:5432/ctr',
      schema: 'public',
    },
  };
}

async function directory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'ctr-identity-config-'));
  directories.add(path);
  return path;
}

async function file(value: unknown, mode = 0o600, raw = false): Promise<string> {
  const path = join(await directory(), 'private.json');
  await writeFile(path, raw ? (value as string | Buffer) : JSON.stringify(value), { mode });
  return path;
}

async function reject(path: string): Promise<void> {
  await expect(loadIdentityConfiguration(path)).rejects.toThrowError(
    /^Identity configuration unavailable$/,
  );
}

describe('private identity configuration', () => {
  it('loads and deeply freezes an owned private bundle', async () => {
    const expected = configuration();
    const loaded = await loadIdentityConfiguration(await file(expected));
    expect(loaded).toEqual(expected);
    for (const value of [
      loaded,
      loaded.github,
      loaded.database,
      loaded.sessionKeys,
      loaded.sessionKeys.keys,
    ])
      expect(Object.isFrozen(value)).toBe(true);
    expect(Object.getPrototypeOf(loaded.sessionKeys.keys)).toBeNull();
    expect(() => Object.assign(loaded.github, { clientSecret: 'replacement' })).toThrow(TypeError);
    expect(() => Object.assign(loaded.sessionKeys.keys, { current: 'replacement' })).toThrow(
      TypeError,
    );
  });

  it('requires an explicit boolean to enable routing reads', async () => {
    const base = configuration();
    expect(
      (await loadIdentityConfiguration(await file(base))).database.includeRouting,
    ).toBeUndefined();
    for (const enabled of [true, false]) {
      const value = {
        ...base,
        database: { ...base.database, includeRouting: enabled },
      };
      expect((await loadIdentityConfiguration(await file(value))).database.includeRouting).toBe(
        enabled,
      );
    }
    for (const invalid of [null, 'true', 1, {}, []]) {
      await reject(
        await file({
          ...base,
          database: { ...base.database, includeRouting: invalid },
        }),
      );
    }
  });

  it('requires an explicit boolean to enable pull request number reads', async () => {
    const base = configuration();
    expect(
      (await loadIdentityConfiguration(await file(base))).database.includePullRequestNumber,
    ).toBeUndefined();
    for (const enabled of [true, false]) {
      const value = {
        ...base,
        database: { ...base.database, includePullRequestNumber: enabled },
      };
      expect(
        (await loadIdentityConfiguration(await file(value))).database.includePullRequestNumber,
      ).toBe(enabled);
    }
    for (const invalid of [null, 'true', 1, {}, []]) {
      await reject(
        await file({
          ...base,
          database: { ...base.database, includePullRequestNumber: invalid },
        }),
      );
    }
  });

  it('accepts read-only private files and normalizes an HTTPS origin/default database port', async () => {
    const input = configuration();
    input.publicOrigin = 'https://APP.EXAMPLE.TEST:443/';
    input.github.namespace = 'planner';
    input.github.appId = '9223372036854775807';
    input.database.identityUrl = 'postgres://identity:identity-password@localhost/ctr';
    const loaded = await loadIdentityConfiguration(await file(input, 0o400));
    expect(loaded.publicOrigin).toBe('https://app.example.test');
    expect(loaded.github.namespace).toBe('planner');
    expect(loaded.database.identityUrl).toBe(
      'postgres://identity:identity-password@localhost:5432/ctr',
    );
  });

  it('supports explicit hostname-verified PostgreSQL TLS and a trusted public CA file', async () => {
    const root = await directory();
    const certificate = join(root, 'root ca.pem');
    // This fixture proves path/configuration handling, not certificate validity or live TLS.
    await writeFile(certificate, 'synthetic CA path fixture, not a real certificate', {
      mode: 0o644,
    });
    const value = configuration();
    value.database.identityUrl += `?sslrootcert=${encodeURIComponent(certificate)}&sslmode=verify-full`;
    value.database.tenantAuditUrl += '?sslmode=verify-full';
    const loaded = await loadIdentityConfiguration(await file(value));
    const identity = new URL(loaded.database.identityUrl);
    expect([...identity.searchParams]).toEqual([
      ['sslmode', 'verify-full'],
      ['sslrootcert', certificate],
    ]);
    expect(new URL(loaded.database.tenantAuditUrl).searchParams.get('sslmode')).toBe('verify-full');
  });

  it('requires verified TLS for each remote database pool and permits exact loopback hosts', async () => {
    const fields = ['identityUrl', 'tenantAuditUrl', 'securityAuditUrl'] as const;
    for (const field of fields) {
      for (const host of [
        'db.example.test',
        'localhost.example.test',
        '127.1',
        '127.0.0.2',
        '[::ffff:127.0.0.1]',
      ]) {
        const value = configuration();
        value.database[field] = `postgresql://unique:synthetic-password@${host}/ctr`;
        await reject(await file(value));
      }
      for (const option of [
        'sslmode=disable',
        'sslmode=require',
        'sslmode=verify-ca',
        'sslmode=verify-full&sslmode=verify-full',
        'sslmode=verify-full&host=localhost',
      ]) {
        const invalid = configuration();
        invalid.database[field] =
          `postgresql://unique:synthetic-password@db.example.test/ctr?${option}`;
        await reject(await file(invalid));
      }
      const value = configuration();
      value.database[field] =
        'postgresql://unique:synthetic-password@db.example.test/ctr?sslmode=verify-full';
      expect(
        new URL(
          (await loadIdentityConfiguration(await file(value))).database[field],
        ).searchParams.get('sslmode'),
      ).toBe('verify-full');
      for (const host of ['localhost', '127.0.0.1', '[::1]']) {
        const local = configuration();
        local.database[field] = `postgresql://unique:synthetic-password@${host}/ctr`;
        expect(
          new URL((await loadIdentityConfiguration(await file(local))).database[field]).hostname,
        ).toBe(host);
      }
    }
  });

  it('rejects disabled Node TLS verification for remote and local identity configurations', async () => {
    vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0');
    const local = configuration();
    await reject(await file(local));
    const remote = configuration();
    for (const field of ['identityUrl', 'tenantAuditUrl', 'securityAuditUrl'] as const) {
      remote.database[field] =
        remote.database[field].replace('localhost:5432', 'db.example.test:5432') +
        '?sslmode=verify-full';
    }
    await reject(await file(remote));
    vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '1');
    expect((await loadIdentityConfiguration(await file(remote))).database.identityUrl).toContain(
      'sslmode=verify-full',
    );
  });

  it('rejects absent, linked, writable, special or oversized CA files', async () => {
    const root = await directory();
    const ca = join(root, 'ca.pem');
    await writeFile(ca, 'synthetic CA path fixture', { mode: 0o644 });
    const link = join(root, 'ca-link.pem');
    await symlink(ca, link);
    const insecure = join(root, 'writable-ca.pem');
    await writeFile(insecure, 'synthetic CA path fixture', { mode: 0o600 });
    await chmod(insecure, 0o664);
    const large = join(root, 'oversized-ca.pem');
    await writeFile(large, Buffer.alloc(1_048_577), { mode: 0o644 });
    for (const certificate of [join(root, 'missing'), link, insecure, root, large]) {
      const value = configuration();
      value.database.identityUrl += `?sslmode=verify-full&sslrootcert=${encodeURIComponent(certificate)}`;
      await reject(await file(value));
    }
  });

  it.each([0o640, 0o604, 0o644, 0o620, 0o606])('rejects nonprivate mode %i', async (mode) => {
    const path = await file(configuration());
    await chmod(path, mode);
    await reject(path);
  });

  it('rejects relative paths, final symlinks and symlinked parent paths', async () => {
    await reject('private.json');
    await reject('');
    const target = await file(configuration());
    const root = await directory();
    const link = join(root, 'link.json');
    await symlink(target, link);
    await reject(link);
    const linkedParent = join(root, 'parent');
    await symlink(target.slice(0, target.lastIndexOf('/')), linkedParent, 'dir');
    await reject(join(linkedParent, 'private.json'));
    await reject(`${root}/../${root.slice(root.lastIndexOf('/') + 1)}/private.json`);
  });

  it('rejects missing files, directories and FIFOs without blocking', async () => {
    const root = await directory();
    await reject(join(root, 'missing.json'));
    await reject(root);
    const nested = join(root, 'nested');
    await mkdir(nested, { mode: 0o700 });
    await reject(nested);
    const fifo = join(root, 'private.fifo');
    await promisify(execFile)('mkfifo', ['-m', '600', fifo]);
    await reject(fifo);
  });

  it('enforces the 64 KiB bound while accepting exactly the bound', async () => {
    const value = JSON.stringify(configuration());
    const atLimit = value + ' '.repeat(65_536 - Buffer.byteLength(value));
    expect((await loadIdentityConfiguration(await file(atLimit, 0o600, true))).github.appId).toBe(
      '123',
    );
    await reject(await file(atLimit + ' ', 0o600, true));
    await reject(await file('', 0o600, true));
  });

  it.each(['growth', 'permissions'] as const)(
    'rejects actual file %s during reading and keeps reads bounded',
    async (mutation) => {
      const path = await file(configuration());
      // Pin fixture identity and mutations to one descriptor; a path lookup must
      // not check one inode and then mutate a replacement between filesystem calls.
      const probe = await open(path, 'a+');
      const identity = await probe.stat();
      const prototype = Object.getPrototypeOf(probe) as {
        read: FileHandle['read'];
      };
      const originalRead = prototype.read;
      let mutated = false;
      let totalRead = 0;
      const intercepted = async function (this: FileHandle, ...args: unknown[]) {
        const result = (await Reflect.apply(originalRead, this, args)) as {
          bytesRead: number;
          buffer: Buffer;
        };
        const current = await this.stat();
        if (current.ino === identity.ino && current.dev === identity.dev) {
          totalRead += result.bytesRead;
          if (!mutated) {
            mutated = true;
            if (mutation === 'growth') await probe.appendFile(' '.repeat(131_072));
            else await probe.chmod(0o640);
          }
        }
        return result;
      };
      // Only interpose at read completion to make the real filesystem change deterministic.
      const spy = vi.spyOn(prototype, 'read').mockImplementation(intercepted as FileHandle['read']);
      try {
        await reject(path);
      } finally {
        spy.mockRestore();
        await probe.close();
      }
      expect(mutated).toBe(true);
      expect(totalRead).toBeLessThanOrEqual(65_537);
    },
  );

  it('rejects invalid JSON, invalid UTF-8 and unsafe prototype fields', async () => {
    for (const raw of ['{', 'null', '[]', 'true', '{"__proto__":{"polluted":true}}'])
      await reject(await file(raw, 0o600, true));
    await reject(await file(Buffer.from([0xff, 0xfe, 0xff]), 0o600, true));
    const value = configuration();
    for (const id of ['__proto__', 'constructor', 'prototype']) {
      value.sessionKeys.activeKeyId = id;
      value.sessionKeys.keys = Object.fromEntries([[id, randomBytes(32).toString('base64')]]) as {
        current: string;
      };
      await reject(await file(value));
    }
    expect(Object.prototype).not.toHaveProperty('polluted');
  });

  it.each(['root', 'github', 'sessionKeys', 'database'] as const)(
    'rejects unknown fields at %s level',
    async (level) => {
      const value = configuration();
      const target = level === 'root' ? value : value[level];
      Reflect.set(target, 'unexpected', 'must-not-be-accepted');
      await reject(await file(value));
    },
  );

  it('requires every fixed field and never falls back to environment credentials', async () => {
    vi.stubEnv('DATABASE_URL', 'postgresql://owner:secret@localhost:5432/ctr');
    vi.stubEnv('GITHUB_USER_CLIENT_SECRET', 'environment-secret-must-not-be-used');
    for (const level of ['root', 'github', 'sessionKeys', 'database'] as const) {
      const original = configuration();
      const target = level === 'root' ? original : original[level];
      for (const key of Object.keys(target)) {
        const value = configuration();
        Reflect.deleteProperty(level === 'root' ? value : value[level], key);
        await reject(await file(value));
      }
    }
  });

  it.each([
    'http://app.example.test',
    'https:app.example.test',
    'https://app.example.test/path',
    'https://app.example.test/./',
    'https://user:password@app.example.test',
    'https://app.example.test?',
    'https://app.example.test#',
    'https://app.example.test?query=value',
    'https://app.example.test/#fragment',
    ' https://app.example.test',
    'https://app.example.test\n',
    'https://app.example.test\\',
    'https://app.example.test\u0000',
  ])('rejects nonorigin or unsafe public URL %j', async (publicOrigin) => {
    const value = configuration();
    value.publicOrigin = publicOrigin;
    await reject(await file(value));
  });

  it.each([
    'mysql://user:password@localhost/ctr',
    'postgresql:///ctr',
    'postgresql://localhost/ctr',
    'postgresql://identity@localhost/ctr',
    'postgresql://identity:@localhost/ctr',
    'postgresql://identity:password@localhost',
    'postgresql://identity:password@localhost:0/ctr',
    'postgresql://identity:password@localhost/ctr?',
    'postgresql://identity:password@localhost/ctr#',
    'postgresql://identity:password@localhost/ctr?sslmode=require',
    'postgresql://identity:password@localhost/ctr?sslmode=prefer',
    'postgresql://identity:password@localhost/ctr?sslmode=disable',
    'postgresql://identity:password@localhost/ctr?sslmode=verify-ca',
    'postgresql://identity:password@localhost/ctr?sslmode=verify-full&sslmode=verify-full',
    'postgresql://identity:password@localhost/ctr?sslmode=verify-full&sslrootcert=/a&sslrootcert=/b',
    'postgresql://identity:password@localhost/ctr?sslrootcert=/a',
    'postgresql://identity:password@localhost/ctr?sslmode=verify-full&sslrootcert=relative.pem',
    'postgresql://identity:password@localhost/ctr?sslmode=verify-full&sslrootcert=/a/../b',
    'postgresql://identity:password@localhost/ctr?sslmode=verify-full&sslrootcert=',
    'postgresql://identity:password@localhost/ctr?sslmode=verify-full&options=-crole%3Devil',
    'postgresql://identity:password@localhost/ctr?options=-csearch_path%3Devil',
    'postgresql://identity:password@localhost/ctr?host=/tmp',
    'postgresql://identity:password@localhost/ctr\n',
    'postgresql://identity:pass%00word@localhost/ctr',
    'postgresql://identity:pass%0aword@localhost/ctr',
    'postgresql://identity:pass%zzword@localhost/ctr',
    'postgresql://identity:password@localhost/ctr%00suffix',
  ])('rejects unsupported database URI %j', async (identityUrl) => {
    const value = configuration();
    value.database.identityUrl = identityUrl;
    await reject(await file(value));
  });

  it('rejects duplicate connection identities despite URI aliases and encoding differences', async () => {
    const value = configuration();
    value.database.identityUrl = 'postgresql://identity:password@localhost/ctr';
    value.database.tenantAuditUrl = 'postgres://identity:%70assword@LOCALHOST:5432/ctr';
    await reject(await file(value));
  });

  it.each(['0', '-1', '01', '1e3', '9223372036854775808', '1'.repeat(20), '1\n'])(
    'rejects invalid App ID %j',
    async (appId) => {
      const value = configuration();
      value.github.appId = appId;
      await reject(await file(value));
    },
  );

  it('validates identifiers, opaque header-safe secrets, namespace, schema and keyring', async () => {
    for (const [field, candidates] of [
      ['clientId', ['', 'client id', 'a'.repeat(129), 'identifier\r\n']],
      [
        'clientSecret',
        [
          'short',
          'x'.repeat(4097),
          'has spaces in credential',
          'x'.repeat(16) + '\n',
          'é'.repeat(16),
        ],
      ],
      ['namespace', ['other', '', null]],
    ] as const)
      for (const candidate of candidates) {
        const value = configuration();
        Reflect.set(value.github, field, candidate);
        await reject(await file(value));
      }
    for (const schema of ['', 'Public', 'public; DROP TABLE tenants', 'x'.repeat(64)]) {
      const value = configuration();
      value.database.schema = schema;
      await reject(await file(value));
    }
    const invalidKey = configuration();
    invalidKey.sessionKeys.keys.current = 'not-a-valid-key';
    await reject(await file(invalidKey));
  });

  it('does not reflect paths, credentials, causes or underlying I/O/JSON errors', async () => {
    const root = await directory();
    const path = join(root, 'synthetic-private-path-secret.json');
    await writeFile(path, '{"clientSecret":"synthetic-private-credential-secret"', { mode: 0o600 });
    for (const target of [path, join(root, 'missing-private-path-secret')]) {
      const error: unknown = await loadIdentityConfiguration(target).catch(
        (failure: unknown) => failure,
      );
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe('Identity configuration unavailable');
      expect(error).not.toHaveProperty('cause');
      expect(String(error)).not.toMatch(/private-path|private-credential|ENOENT|JSON/);
    }
  });
});
