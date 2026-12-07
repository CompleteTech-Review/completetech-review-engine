import { generateKeyPairSync, verify, type KeyObject } from 'node:crypto';
import { chmod, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppJwt, type App } from '../src/app-auth.js';
import { createInstallationClient } from '../src/installation-client.js';

const apps = ['review', 'planner'] as const;
const generations = ['old', 'next'] as const;
type Generation = (typeof generations)[number];
type Key = { path: string; publicKey: KeyObject };
const keys = {} as Record<App, Record<Generation, Key>>;
let directory: string;
const prefix = (app: App) => `CTR_${app.toUpperCase()}_APP`;
const environment = (app: App, generation: Generation): NodeJS.ProcessEnv => ({
  [`${prefix(app)}_CLIENT_ID`]: `Iv1.${app}`,
  [`${prefix(app)}_PRIVATE_KEY_PATH`]: keys[app][generation].path,
});
const binding = (app: App) => ({
  app,
  installationId: app === 'review' ? 42 : 43,
  repositoryId: app === 'review' ? 101 : 102,
  owner: 'synthetic',
  repo: app,
});
const pull = { kind: 'pull', number: 1 } as const;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ctr-rotation-'));
  await chmod(directory, 0o700);
  for (const app of apps) {
    keys[app] = {} as Record<Generation, Key>;
    for (const generation of generations) {
      const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
      const path = join(directory, `${app}-${generation}.pem`);
      await writeFile(path, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), {
        mode: 0o600,
        flag: 'wx',
      });
      keys[app][generation] = { path, publicKey: pair.publicKey };
      expect((await stat(path)).mode & 0o777).toBe(0o600);
    }
  }
});
afterAll(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-18T12:00:00Z'));
});
afterEach(() => vi.useRealTimers());

// Owned, in-memory protocol authority: no native fetch, sockets or GitHub account.
// Production code signs and mints; node:crypto independently verifies the signature.
function authority() {
  const active = new Map<App, Set<Generation>>(apps.map((app) => [app, new Set(generations)]));
  const minted: { app: App; generation: Generation }[] = [];
  const tokens = new Map<string, { app: App; expires: number }>();
  const attempts: App[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    expect(url.origin).toBe('https://api.github.com');
    expect(init?.redirect).toBe('manual');
    const credential = new Headers(init?.headers).get('authorization')?.slice(7) ?? '';
    const app = apps.find(
      (candidate) =>
        url.pathname === `/app/installations/${binding(candidate).installationId}/access_tokens` ||
        url.pathname === `/repos/synthetic/${candidate}/pulls/1`,
    );
    if (!app) throw new Error('Unexpected owned authority route');
    if (init?.method === 'POST') {
      attempts.push(app);
      const parts = credential.split('.');
      if (parts.length !== 3) return json({}, 401);
      const [header, payload, signature] = parts as [string, string, string];
      const claims = JSON.parse(Buffer.from(payload, 'base64url').toString()) as {
        iss: string;
        iat: number;
        exp: number;
      };
      expect(JSON.parse(Buffer.from(header, 'base64url').toString())).toEqual({
        alg: 'RS256',
        typ: 'JWT',
      });
      const now = Math.floor(Date.now() / 1000);
      expect(claims.iat).toBe(now - 60);
      expect(claims.exp).toBe(now + 540);
      const generation = [...active.get(app)!].find((candidate) =>
        verify(
          'RSA-SHA256',
          Buffer.from(`${header}.${payload}`),
          keys[app][candidate].publicKey,
          Buffer.from(signature, 'base64url'),
        ),
      );
      if (claims.iss !== `Iv1.${app}` || !generation) return json({}, 401);
      expect(JSON.parse(String(init.body))).toEqual({
        repository_ids: [binding(app).repositoryId],
        permissions: { contents: 'read', pull_requests: 'read' },
      });
      minted.push({ app, generation });
      const token = `synthetic-installation-${minted.length}`;
      const expires = Date.now() + 3_600_000;
      tokens.set(token, { app, expires });
      return json(
        {
          token,
          expires_at: new Date(expires).toISOString(),
          permissions: { contents: 'read', pull_requests: 'read' },
          repositories: [{ id: binding(app).repositoryId }],
        },
        201,
      );
    }
    const token = tokens.get(credential);
    // Deliberately independent token lifetime: this is a cache test, not a claim
    // about GitHub's treatment of installation tokens after key deletion.
    if (!token || token.app !== app || token.expires <= Date.now()) return json({}, 401);
    return json({ number: 1, app });
  };
  return { fetcher, active, minted, attempts };
}

describe('explicit signing-key rotation with generated RSA keys', () => {
  it.each(apps)('%s overlaps, switches, rolls back and retires without fallback', async (app) => {
    const owned = authority();
    const other = app === 'review' ? 'planner' : 'review';
    const selected = { ...environment(app, 'old'), ...environment(other, 'old') };
    const old = createInstallationClient(binding(app), selected, owned.fetcher);
    const peer = createInstallationClient(binding(other), selected, owned.fetcher);
    const clients = [old, peer];
    try {
      await expect(old.request(pull)).resolves.toEqual({ number: 1, app });
      await expect(peer.request(pull)).resolves.toEqual({ number: 1, app: other });
      selected[`${prefix(app)}_PRIVATE_KEY_PATH`] = keys[app].next.path;
      const next = createInstallationClient(binding(app), selected, owned.fetcher);
      clients.push(next);
      await expect(next.request(pull)).resolves.toEqual({ number: 1, app });
      expect(owned.minted).toEqual([
        { app, generation: 'old' },
        { app: other, generation: 'old' },
        { app, generation: 'next' },
      ]);
      // Changing the supplied object does not retarget an already-created client.
      // Expire both cached tokens to prove fresh signing by both selected paths.
      vi.setSystemTime(Date.now() + 3_540_000);
      await old.request(pull);
      await next.request(pull);
      expect(owned.minted.slice(-2)).toEqual([
        { app, generation: 'old' },
        { app, generation: 'next' },
      ]);
      // Explicit rollback while old is registered also works after a cache miss.
      const rollback = createInstallationClient(
        binding(app),
        environment(app, 'old'),
        owned.fetcher,
      );
      clients.push(rollback);
      vi.setSystemTime(Date.now() + 3_540_000);
      await rollback.request(pull);
      expect(owned.minted.at(-1)).toEqual({ app, generation: 'old' });
      owned.active.get(app)!.delete('old');
      const mintCount = owned.minted.length;
      await rollback.request(pull);
      expect(owned.minted).toHaveLength(mintCount); // Warm cache is not a signing probe.
      old.close();
      const reopened = createInstallationClient(
        binding(app),
        environment(app, 'old'),
        owned.fetcher,
      );
      clients.push(reopened);
      await reopened.request(pull);
      expect(owned.minted).toHaveLength(mintCount); // close() does not purge shared cache.
      vi.setSystemTime(Date.now() + 3_540_000);
      const attempts = owned.attempts.length;
      await expect(reopened.request(pull)).rejects.toMatchObject({ reason: 'http', status: 401 });
      expect(owned.attempts).toHaveLength(attempts + 1); // No automatic retry with next.
      await next.request(pull);
      await peer.request(pull);
      expect(owned.minted.slice(-2)).toEqual([
        { app, generation: 'next' },
        { app: other, generation: 'old' },
      ]);
    } finally {
      for (const client of clients) client.close();
    }
  });

  it.each(apps)('%s rejects the other App key even with the expected issuer', async (app) => {
    const owned = authority();
    const other = app === 'review' ? 'planner' : 'review';
    const client = createInstallationClient(
      binding(app),
      {
        ...environment(app, 'next'),
        [`${prefix(app)}_PRIVATE_KEY_PATH`]: keys[other].next.path,
      },
      owned.fetcher,
    );
    try {
      await expect(client.request(pull)).rejects.toMatchObject({ reason: 'http', status: 401 });
      expect(owned.minted).toHaveLength(0);
      expect(owned.attempts).toEqual([app]);
    } finally {
      client.close();
    }
  });

  it.each(apps)('%s fails closed for an unavailable selected key', async (app) => {
    const env = {
      ...environment('review', 'old'),
      ...environment('planner', 'old'),
      [`${prefix(app)}_PRIVATE_KEY_PATH`]: join(directory, 'missing.pem'),
    };
    await expect(createAppJwt(app, env)).rejects.toThrow('Invalid App signing configuration');
    const owned = authority();
    const client = createInstallationClient(binding(app), env, owned.fetcher);
    try {
      await expect(client.request(pull)).rejects.toMatchObject({ reason: 'configuration' });
      expect(owned.attempts).toHaveLength(0);
    } finally {
      client.close();
    }
  });
});
