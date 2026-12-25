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
