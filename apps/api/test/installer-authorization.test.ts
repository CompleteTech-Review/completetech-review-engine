import { describe, expect, it, vi } from 'vitest';
import { createGitHubUserClient, type GitHubUserClient } from '../src/github-user-client.js';
import {
  completeInstallerAuthorization,
  type PendingInstallerSetup,
  type PendingInstallerSetupStore,
} from '../src/installer-authorization.js';

const accessToken = `ghu_${'a'.repeat(180)}`;
const setupId = 's'.repeat(48);
const browserBinding = 'b'.repeat(48);
const pending: PendingInstallerSetup = { appId: '9001', installationId: '101', expiresAt: 5000 };

function fixture(overrides: Partial<PendingInstallerSetup> = {}) {
  let available = true;
  const store: PendingInstallerSetupStore = {
    claim: vi.fn(async ({ browserBinding: supplied, now }) => {
      if (!available || supplied !== browserBinding || now >= pending.expiresAt) return null;
      available = false;
      return { ...pending, ...overrides };
    }),
  };
  const calls: string[] = [];
  const transport: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    calls.push(url.pathname);
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${accessToken}`);
    if (url.pathname === '/user') return Response.json({ id: 77, login: 'installer' });
    if (url.pathname === '/user/installations')
      return Response.json({
        total_count: 1,
        installations: [{ id: 101, app_id: 9001, suspended_at: null }],
      });
    if (url.pathname === '/user/installations/101/repositories')
      return Response.json({
        total_count: 1,
        repositories: [{ id: 808, full_name: 'trusted/repo', permissions: { pull: true } }],
      });
    return new Response(null, { status: 404 });
  };
  const client = createGitHubUserClient({
    clientId: 'synthetic-client',
    clientSecret: `secret-${'z'.repeat(24)}`,
    redirectUri: 'https://app.example.test/auth/callback',
    fetch: transport,
  });
  return { client, store, calls, expire: () => (available = false) };
}

const input = (
  client: GitHubUserClient,
  store: PendingInstallerSetupStore,
  setupInstallationHint?: string,
) => ({
  setupId,
  browserBinding,
  accessToken,
  ...(setupInstallationHint === undefined ? {} : { setupInstallationHint }),
  client,
  store,
  now: 1000,
});

describe('internal installer authorization completion', () => {
  it('returns verified user and trusted installation IDs, ignoring the setup query hint', async () => {
    const state = fixture();
    await expect(
      completeInstallerAuthorization(input(state.client, state.store, '999')),
    ).resolves.toEqual({
      ok: true,
      githubUserId: '77',
      installationId: '101',
    });
    expect(state.calls).toEqual([
      '/user',
      '/user/installations',
      '/user/installations/101/repositories',
    ]);
  });

  it('denies when the trusted app binding differs', async () => {
    const state = fixture({ appId: '9002' });
    await expect(completeInstallerAuthorization(input(state.client, state.store))).resolves.toEqual(
      {
        ok: false,
        reason: 'denied',
      },
    );
  });

  it('denies a user with no accessible repositories for the bound installation', async () => {
    const state = fixture();
    const client = {
      ...state.client,
      accessibleRepositories: vi
        .fn<NonNullable<GitHubUserClient['accessibleRepositories']>>()
        .mockResolvedValue([]),
    } satisfies GitHubUserClient;
    await expect(completeInstallerAuthorization(input(client, state.store))).resolves.toEqual({
      ok: false,
      reason: 'denied',
    });
  });

  it('rejects stale, browser-mismatched, and repeated pending setup completion', async () => {
    const stale = fixture();
    await expect(
      completeInstallerAuthorization({ ...input(stale.client, stale.store), now: 5000 }),
    ).resolves.toMatchObject({
      ok: false,
      reason: 'denied',
    });
    const bound = fixture();
    await expect(
      completeInstallerAuthorization({
        ...input(bound.client, bound.store),
        browserBinding: 'x'.repeat(48),
      }),
    ).resolves.toMatchObject({
      ok: false,
      reason: 'denied',
    });
    const repeated = fixture();
    const request = input(repeated.client, repeated.store);
    await expect(completeInstallerAuthorization(request)).resolves.toMatchObject({ ok: true });
    await expect(completeInstallerAuthorization(request)).resolves.toEqual({
      ok: false,
      reason: 'denied',
    });
  });

  it('returns unavailable when the GitHub user client is unavailable and keeps provider values out of errors', async () => {
    const state = fixture();
    const unavailable = createGitHubUserClient({
      clientId: 'synthetic-client',
      clientSecret: `secret-${'z'.repeat(24)}`,
      redirectUri: 'https://app.example.test/auth/callback',
      fetch: vi.fn<typeof fetch>().mockRejectedValue(new Error(accessToken)),
    });
    const result = await completeInstallerAuthorization(input(unavailable, state.store));
    expect(result).toEqual({ ok: false, reason: 'unavailable' });
    expect(JSON.stringify(result)).not.toContain(accessToken);
  });
});
