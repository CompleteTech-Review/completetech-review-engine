import { describe, expect, it, vi } from 'vitest';
import {
  linkInstallationToPayer,
  type InstallationLinkRequest,
  type InstallationPayerLinkPorts,
} from '../src/installation-payer-link.js';

const request: InstallationLinkRequest = {
  channel: 'stripe:test',
  subscriptionId: 'sub-synthetic-1',
  tenantId: 'tenant-alpha',
  accountId: 'account-alpha',
  installationId: 'installation-17',
  installerActorId: 'user-synthetic-1',
  payerId: 'payer-alpha',
};

function ports(overrides: Partial<InstallationPayerLinkPorts> = {}): InstallationPayerLinkPorts {
  return {
    currentInstallerAuthorization: vi.fn(async () => ({
      trusted: true,
      current: true,
      actorId: 'user-synthetic-1',
      accountId: request.accountId,
      installationId: request.installationId,
    })),
    verifyPayerAuthority: vi.fn(async () => ({
      verified: true,
      accountId: request.accountId,
      payerId: request.payerId,
    })),
    subscriptionClaims: vi.fn(async () => ({ claims: [], complete: true })),
    persistAtomically: vi.fn(async () => 'inserted' as const),
    ...overrides,
  };
}

describe('installation payer link', () => {
  it('persists an authorized first link as a scoped proposal', async () => {
    const deps = ports();
    const result = await linkInstallationToPayer(request, deps);
    expect(result).toEqual({
      status: 'linked',
      proposal: {
        tenantId: 'tenant-alpha',
        accountId: 'account-alpha',
        installationId: 'installation-17',
        channel: 'stripe:test',
        subscriptionId: 'sub-synthetic-1',
        payerId: 'payer-alpha',
      },
    });
    expect(deps.currentInstallerAuthorization).toHaveBeenCalledTimes(2);
    expect(deps.persistAtomically).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toMatch(/tenant-beta|payer-secret|account-secret/);
  });

  it('refuses an unrelated installer without reading claims or writing', async () => {
    const deps = ports({
      currentInstallerAuthorization: vi.fn(async () => ({
        trusted: true,
        current: true,
        actorId: 'unrelated-user',
        accountId: request.accountId,
        installationId: request.installationId,
      })),
    });
    expect(await linkInstallationToPayer(request, deps)).toEqual({
      status: 'refused',
      reason: 'authorization_unavailable',
    });
    expect(deps.subscriptionClaims).not.toHaveBeenCalled();
    expect(deps.persistAtomically).not.toHaveBeenCalled();
  });

  it('refuses payer authority from the wrong organization without writing', async () => {
    const deps = ports({
      verifyPayerAuthority: vi.fn(async () => ({
        verified: true,
        accountId: 'account-secret',
        payerId: request.payerId,
      })),
    });
    expect(await linkInstallationToPayer(request, deps)).toEqual({
      status: 'refused',
      reason: 'payer_unverified',
    });
    expect(deps.subscriptionClaims).not.toHaveBeenCalled();
    expect(deps.persistAtomically).not.toHaveBeenCalled();
  });

  it('treats matching duplicate claims and an atomic matching row as replay', async () => {
    const claim = {
      channel: request.channel,
      subscriptionId: request.subscriptionId,
      tenantId: request.tenantId,
      accountId: request.accountId,
      payerId: request.payerId,
    };
    const deps = ports({
      subscriptionClaims: vi.fn(async () => ({ claims: [claim, { ...claim }], complete: true })),
      persistAtomically: vi.fn(async () => 'matching' as const),
    });
    expect((await linkInstallationToPayer(request, deps)).status).toBe('replay');
  });

  it('quarantines a conflicting payer without exposing its claim', async () => {
    const deps = ports({
      subscriptionClaims: vi.fn(async () => ({
        claims: [
          {
            channel: request.channel,
            subscriptionId: request.subscriptionId,
            tenantId: 'tenant-beta',
            accountId: 'account-secret',
            payerId: 'payer-secret',
          },
        ],
        complete: true,
      })),
    });
    const result = await linkInstallationToPayer(request, deps);
    expect(result).toEqual({ status: 'quarantined', reason: 'conflicting_claims' });
    expect(JSON.stringify(result)).not.toMatch(/tenant-beta|account-secret|payer-secret/);
    expect(deps.persistAtomically).not.toHaveBeenCalled();
  });

  it('quarantines reassignment detected by the atomic persistence boundary', async () => {
    const deps = ports({ persistAtomically: vi.fn(async () => 'conflict' as const) });
    expect(await linkInstallationToPayer(request, deps)).toEqual({
      status: 'quarantined',
      reason: 'conflicting_claims',
    });
  });

  it('refuses a retry when installer authorization is lost before persistence', async () => {
    const auth = vi
      .fn()
      .mockResolvedValueOnce({
        trusted: true,
        current: true,
        actorId: 'user-synthetic-1',
        accountId: request.accountId,
        installationId: request.installationId,
      })
      .mockResolvedValueOnce({
        trusted: true,
        current: false,
        actorId: 'user-synthetic-1',
        accountId: request.accountId,
        installationId: request.installationId,
      });
    const deps = ports({ currentInstallerAuthorization: auth });
    expect(await linkInstallationToPayer(request, deps)).toEqual({
      status: 'refused',
      reason: 'authorization_unavailable',
    });
    expect(deps.persistAtomically).not.toHaveBeenCalled();
  });

  it.each([
    undefined,
    null,
    {},
    { claims: undefined, complete: true },
    { claims: null, complete: true },
    { claims: 42, complete: true },
    { claims: [], complete: undefined },
    { claims: [], complete: 'true' },
  ])('refuses malformed claim snapshot %# without writing', async (snapshot) => {
    const deps = ports({
      subscriptionClaims: vi.fn(
        async () => snapshot,
      ) as InstallationPayerLinkPorts['subscriptionClaims'],
    });
    expect(await linkInstallationToPayer(request, deps)).toEqual({
      status: 'refused',
      reason: 'ownership_unavailable',
    });
    expect(deps.persistAtomically).not.toHaveBeenCalled();
  });

  it.each([undefined, null])('refuses missing authorization %# without writing', async (auth) => {
    const deps = ports({
      currentInstallerAuthorization: vi.fn(
        async () => auth,
      ) as unknown as InstallationPayerLinkPorts['currentInstallerAuthorization'],
    });
    expect(await linkInstallationToPayer(request, deps)).toEqual({
      status: 'refused',
      reason: 'authorization_unavailable',
    });
    expect(deps.persistAtomically).not.toHaveBeenCalled();
  });

  it('refuses an unexpected atomic persistence result', async () => {
    const deps = ports({
      persistAtomically: vi.fn(
        async () => undefined,
      ) as unknown as InstallationPayerLinkPorts['persistAtomically'],
    });
    expect(await linkInstallationToPayer(request, deps)).toEqual({
      status: 'refused',
      reason: 'ownership_unavailable',
    });
  });

  it('refuses incomplete or malformed claim evidence', async () => {
    const deps = ports({
      subscriptionClaims: vi.fn(async () => ({
        claims: [
          {
            channel: request.channel,
            subscriptionId: request.subscriptionId,
            tenantId: request.tenantId,
            accountId: request.accountId,
            payerId: 'payer-old',
          },
        ],
        complete: false,
      })),
    });
    expect(await linkInstallationToPayer(request, deps)).toEqual({
      status: 'quarantined',
      reason: 'incomplete_history',
    });
    expect(deps.persistAtomically).not.toHaveBeenCalled();
  });
});
