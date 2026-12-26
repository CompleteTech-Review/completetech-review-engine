import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { reconcileSignedInstallationWebhook } from '../src/webhook.js';
import type { InstallationAcquisition, InstallationControl } from '../src/runtime.js';

const deliveryId = '10000000-0000-4000-8000-000000000001';
const binding = {
  tenantId: '10000000-0000-4000-8000-000000000002',
  organizationId: '10000000-0000-4000-8000-000000000003',
  organizationGithubId: '42',
  installationId: '10000000-0000-4000-8000-000000000004',
  githubInstallationId: '43',
  app: 'review' as const,
  githubAppId: '44',
  revision: '3',
  state: 'active' as const,
};
const observation = {
  state: 'suspended' as const,
  installationId: '43',
  appId: '44',
  accountId: '42',
  suspendedAt: '2026-01-01T00:00:00Z',
  repositories: [],
};
const result = {
  status: 'applied' as const,
  revision: '4',
  state: 'suspended' as const,
};
const secret = Buffer.from('a private app secret');
const body = (action = 'suspend', installation = 43, account = 42, app = 44) =>
  Buffer.from(
    JSON.stringify({
      action,
      installation: { id: installation, app_id: app, account: { id: account } },
    }),
  );
const signature = (value: Buffer) =>
  `sha256=${createHmac('sha256', secret).update(value).digest('hex')}`;
function setup() {
  const read = vi.fn<InstallationControl['read']>(async () => ({ ...binding }));
  const apply = vi.fn<InstallationControl['apply']>(async () => ({
    ...result,
  }));
  const acquire = vi.fn<InstallationAcquisition>(async () => ({
    ...observation,
  }));
  return {
    read,
    apply,
    acquire,
    control: { read, apply } satisfies InstallationControl,
  };
}
function input(value: Buffer) {
  return {
    body: value,
    secret,
    signature: signature(value),
    event: 'installation',
    deliveryId,
  };
}

describe('signed installation trigger', () => {
  it.each(['created', 'deleted', 'suspend', 'unsuspend'])(
    'reconciles %s via authoritative capture and commit',
    async (action) => {
      const p = setup();
      expect(
        await reconcileSignedInstallationWebhook(
          p.control,
          p.acquire,
          { app: 'review' },
          input(body(action)),
        ),
      ).toEqual(result);
      expect(p.apply).toHaveBeenCalledWith(
        {
          deliveryId,
          expectedRevision: '3',
          expectedBinding: binding,
          observation,
        },
        expect.any(AbortSignal),
      );
    },
  );
  it('rejects a modified body, malformed signature and unrelated event before reading the control binding', async () => {
    for (const bad of [
      { ...input(body()), body: body('deleted') },
      { ...input(body()), signature: 'sha256=bad' },
      { ...input(body()), event: 'push' },
      input(body('new_permissions_accepted')),
      input(Buffer.from(body().toString().replace('"suspend"', '["suspend"]'))),
      input(Buffer.from([0xff])),
      input(Buffer.from('null')),
      input(Buffer.from('{"action":"created"}')),
      { ...input(body()), secret: Buffer.from('different synthetic key') },
      { ...input(body()), deliveryId: 'not-a-uuid' },
    ]) {
      const p = setup();
      await expect(
        reconcileSignedInstallationWebhook(p.control, p.acquire, { app: 'review' }, bad),
      ).rejects.toThrow();
      expect(p.read).not.toHaveBeenCalled();
    }
  });
  it.each([
    body('suspend', 999),
    body('suspend', 43, 999),
    body('suspend', 43, 42, 777),
    body('deleted', 43, 42, 0),
  ])('refuses a signed event for a different binding', async (value) => {
    const p = setup();
    await expect(
      reconcileSignedInstallationWebhook(p.control, p.acquire, { app: 'review' }, input(value)),
    ).rejects.toThrow();
    expect(p.acquire).not.toHaveBeenCalled();
    expect(p.apply).not.toHaveBeenCalled();
  });
  it('does not acquire using the wrong configured app', async () => {
    const p = setup();
    await expect(
      reconcileSignedInstallationWebhook(p.control, p.acquire, { app: 'planner' }, input(body())),
    ).rejects.toThrow();
    expect(p.acquire).not.toHaveBeenCalled();
  });
});

describe('signed installation repository scope trigger', () => {
  const event = 'installation_repositories';
  function scope(overrides: Record<string, unknown> = {}) {
    return {
      ...input(
        Buffer.from(
          JSON.stringify({
            action: 'added',
            installation: { id: 43, app_id: 44, account: { id: 42 } },
            repository_selection: 'selected',
            repositories_added: [{ id: 51 }],
            repositories_removed: [],
            ...overrides,
          }),
        ),
      ),
      event,
    };
  }

  it.each([
    ['added', 'selected', [{ id: 51 }], []],
    ['removed', 'selected', [], [{ id: 52 }]],
    ['removed', 'selected', [], []],
    ['added', 'all', [], []],
  ] as const)(
    'uses the current observation for %s (%s), even when the delivery is stale',
    async (action, selection, added, removed) => {
      const p = setup();
      const delivery = scope({
        action,
        repository_selection: selection,
        repositories_added: added,
        repositories_removed: removed,
      });
      await expect(
        reconcileSignedInstallationWebhook(p.control, p.acquire, { app: 'review' }, delivery),
      ).resolves.toEqual(result);
      expect(p.acquire).toHaveBeenCalledOnce();
      expect(p.apply).toHaveBeenCalledWith(
        { deliveryId, expectedRevision: '3', expectedBinding: binding, observation },
        expect.any(AbortSignal),
      );
    },
  );

  it('passes the acquired membership, not the signed delta, to the atomic apply capability', async () => {
    const p = setup();
    const current = {
      ...observation,
      state: 'active' as const,
      suspendedAt: null,
      repositories: [
        {
          id: '53',
          ownerId: '42',
          fullName: 'example/current',
          defaultBranch: 'main',
          archived: false,
        },
      ],
    };
    p.acquire.mockResolvedValueOnce(current);
    await reconcileSignedInstallationWebhook(
      p.control,
      p.acquire,
      { app: 'review' },
      scope({ action: 'removed', repositories_removed: [{ id: 53 }] }),
    );
    expect(p.apply).toHaveBeenCalledOnce();
    expect(p.apply).toHaveBeenCalledWith(
      { deliveryId, expectedRevision: '3', expectedBinding: binding, observation: current },
      expect.any(AbortSignal),
    );
  });

  it('does not apply a scope change when the authoritative acquisition fails', async () => {
    const p = setup();
    p.acquire.mockRejectedValueOnce(new Error('acquisition failed'));
    await expect(
      reconcileSignedInstallationWebhook(
        p.control,
        p.acquire,
        { app: 'review' },
        scope({ action: 'removed', repositories_removed: [{ id: 53 }] }),
      ),
    ).rejects.toMatchObject({ reason: 'unavailable' });
    expect(p.apply).not.toHaveBeenCalled();
  });

  it('rejects mismatched events, malformed scope and altered bytes before lookup', async () => {
    for (const invalid of [
      { ...scope(), event: 'installation' },
      { ...input(body('created')), event },
      { ...scope(), body: scope({ action: 'removed' }).body },
      scope({ action: 'suspend' }),
      scope({ action: 'edited' }),
      scope({ repository_selection: undefined }),
      scope({ repository_selection: 'some' }),
      scope({ repositories_removed: undefined }),
      scope({ repositories_added: {} }),
      scope({ repositories_added: [null] }),
      scope({ repositories_added: [{ id: '51' }] }),
      scope({ repositories_removed: [{ id: 0 }] }),
      scope({ repositories_removed: [{ id: Number.MAX_SAFE_INTEGER + 1 }] }),
    ]) {
      const p = setup();
      await expect(
        reconcileSignedInstallationWebhook(p.control, p.acquire, { app: 'review' }, invalid),
      ).rejects.toThrow();
      expect(p.read).not.toHaveBeenCalled();
    }
  });

  it.each([
    { id: 43, app_id: 99, account: { id: 42 } },
    { id: 99, app_id: 44, account: { id: 42 } },
    { id: 43, app_id: 44, account: { id: 99 } },
  ])('refuses a signed scope change for a different binding', async (installation) => {
    const p = setup();
    await expect(
      reconcileSignedInstallationWebhook(
        p.control,
        p.acquire,
        { app: 'review' },
        scope({ installation }),
      ),
    ).rejects.toThrow();
    expect(p.acquire).not.toHaveBeenCalled();
    expect(p.apply).not.toHaveBeenCalled();
  });
});

describe('signed repository identity triggers', () => {
  function delivery(action: string, installationId = 43, repositoryId: unknown = 51) {
    const value = Buffer.from(
      JSON.stringify({
        action,
        installation: { id: installationId },
        repository: { id: repositoryId },
      }),
    );
    return { ...input(value), event: 'repository' };
  }

  it.each(['renamed', 'transferred', 'deleted'])(
    'reconciles current scope for %s',
    async (action) => {
      const p = setup();
      await expect(
        reconcileSignedInstallationWebhook(
          p.control,
          p.acquire,
          { app: 'review' },
          delivery(action),
        ),
      ).resolves.toEqual(result);
      expect(p.acquire).toHaveBeenCalledOnce();
      expect(p.apply).toHaveBeenCalledWith(
        { deliveryId, expectedRevision: '3', expectedBinding: binding, observation },
        expect.any(AbortSignal),
      );
    },
  );

  it('rejects unrelated, malformed and tampered deliveries before lookup', async () => {
    for (const bad of [
      delivery('created'),
      delivery('deleted', 43, 0),
      delivery('deleted', 43, '51'),
      { ...delivery('deleted'), signature: 'sha256=' + '0'.repeat(64) },
    ]) {
      const p = setup();
      await expect(
        reconcileSignedInstallationWebhook(p.control, p.acquire, { app: 'review' }, bad),
      ).rejects.toThrow();
      expect(p.read).not.toHaveBeenCalled();
      expect(p.apply).not.toHaveBeenCalled();
    }
  });

  it('refuses a different installation before acquisition', async () => {
    const p = setup();
    await expect(
      reconcileSignedInstallationWebhook(
        p.control,
        p.acquire,
        { app: 'review' },
        delivery('transferred', 99),
      ),
    ).rejects.toThrow();
    expect(p.acquire).not.toHaveBeenCalled();
    expect(p.apply).not.toHaveBeenCalled();
  });

  it('does not apply if current acquisition fails', async () => {
    const p = setup();
    p.acquire.mockRejectedValue(new Error('unavailable'));
    await expect(
      reconcileSignedInstallationWebhook(
        p.control,
        p.acquire,
        { app: 'review' },
        delivery('deleted'),
      ),
    ).rejects.toThrow();
    expect(p.apply).not.toHaveBeenCalled();
  });
});
