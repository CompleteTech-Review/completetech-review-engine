import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  reconcileInstallation,
  type InstallationAcquisition,
  type InstallationControl,
} from '../src/runtime.js';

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
  state: 'active' as const,
  installationId: '43',
  appId: '44',
  accountId: '42',
  suspendedAt: null,
  repositories: [],
};
const applied = { status: 'applied' as const, revision: '4', state: 'active' as const };
function ports() {
  const read = vi.fn<InstallationControl['read']>(async () => ({ ...binding }));
  const apply = vi.fn<InstallationControl['apply']>(async () => ({ ...applied }));
  const acquire = vi.fn<InstallationAcquisition>(async () => ({ ...observation }));
  return { read, apply, acquire, control: { read, apply } satisfies InstallationControl };
}
afterEach(() => vi.useRealTimers());

describe('installation reconciliation caller', () => {
  it('uses only the scoped control binding and waits for confirmed persistence', async () => {
    const p = ports();
    let commit!: () => void;
    p.apply.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        commit = resolve;
      });
      return applied;
    });
    let finished = false;
    const pending = reconcileInstallation(p.control, p.acquire, { app: 'review' }, { deliveryId });
    void pending.then(() => {
      finished = true;
    });
    await vi.waitFor(() => expect(p.apply).toHaveBeenCalledTimes(1));
    expect(finished).toBe(false);
    expect(p.acquire.mock.calls[0]?.[0]).toEqual(binding);
    expect(p.apply.mock.calls[0]?.[0]).toEqual({
      deliveryId,
      expectedRevision: '3',
      expectedBinding: binding,
      observation,
    });
    commit();
    expect(await pending).toEqual(applied);
  });

  it('does not acquire or apply through a different configured app', async () => {
    const p = ports();
    await expect(
      reconcileInstallation(p.control, p.acquire, { app: 'planner' }, { deliveryId }),
    ).rejects.toMatchObject({ reason: 'configuration' });
    expect(p.acquire).not.toHaveBeenCalled();
    expect(p.apply).not.toHaveBeenCalled();
  });

  it('does not start any capability after an already cancelled invocation', async () => {
    const p = ports();
    const controller = new AbortController();
    controller.abort();
    await expect(
      reconcileInstallation(
        p.control,
        p.acquire,
        { app: 'review' },
        { deliveryId },
        controller.signal,
      ),
    ).rejects.toMatchObject({ reason: 'cancelled' });
    expect(p.read).not.toHaveBeenCalled();
    expect(p.apply).not.toHaveBeenCalled();
  });

  it('refuses late acquisition after cancellation even if that port ignores its signal', async () => {
    const p = ports();
    let finish!: (value: typeof observation) => void;
    const acquire: InstallationAcquisition = vi.fn<InstallationAcquisition>(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const controller = new AbortController();
    const pending = reconcileInstallation(
      p.control,
      acquire,
      { app: 'review' },
      { deliveryId },
      controller.signal,
    );
    const rejected = expect(pending).rejects.toMatchObject({ reason: 'cancelled' });
    await vi.waitFor(() => expect(acquire).toHaveBeenCalledTimes(1));
    controller.abort();
    await rejected;
    finish(observation);
    await Promise.resolve();
    expect(p.apply).not.toHaveBeenCalled();
  });

  it('bounds an uncooperative acquisition without allowing a late mutation', async () => {
    vi.useFakeTimers();
    const p = ports();
    let finish!: (value: typeof observation) => void;
    const acquire: InstallationAcquisition = () =>
      new Promise((resolve) => {
        finish = resolve;
      });
    const pending = reconcileInstallation(p.control, acquire, { app: 'review' }, { deliveryId });
    const rejected = expect(pending).rejects.toMatchObject({ reason: 'timeout' });
    await vi.advanceTimersByTimeAsync(45_000);
    await rejected;
    finish(observation);
    await Promise.resolve();
    expect(p.apply).not.toHaveBeenCalled();
  });

  it('cannot report applied when cancellation wins an unconfirmed commit', async () => {
    const p = ports();
    const controller = new AbortController();
    let finish!: () => void;
    p.apply.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return applied;
    });
    const pending = reconcileInstallation(
      p.control,
      p.acquire,
      { app: 'review' },
      { deliveryId },
      controller.signal,
    );
    const rejected = expect(pending).rejects.toMatchObject({ reason: 'cancelled' });
    await vi.waitFor(() => expect(p.apply).toHaveBeenCalledTimes(1));
    controller.abort();
    await rejected;
    finish();
  });

  it.each(['read', 'acquire', 'apply'] as const)('redacts arbitrary %s failures', async (phase) => {
    const p = ports();
    p[phase].mockRejectedValueOnce(new Error('private credential/body/database diagnostic'));
    const pending = reconcileInstallation(p.control, p.acquire, { app: 'review' }, { deliveryId });
    await expect(pending).rejects.toMatchObject({ reason: 'unavailable' });
    await expect(pending).rejects.not.toThrow('private');
    if (phase !== 'apply') expect(p.apply).not.toHaveBeenCalled();
  });

  it('preserves confirmed replay rather than presenting it as a new change', async () => {
    const p = ports();
    p.apply.mockResolvedValueOnce({ ...applied, status: 'replayed' });
    await expect(
      reconcileInstallation(p.control, p.acquire, { app: 'review' }, { deliveryId }),
    ).resolves.toMatchObject({ status: 'replayed', revision: '4' });
  });

  it('pins delivery ID and configuration before asynchronous work', async () => {
    const p = ports();
    const input = { deliveryId };
    const configuration: { app: 'review' | 'planner' } = { app: 'review' };
    p.read.mockImplementationOnce(async () => {
      input.deliveryId = '20000000-0000-4000-8000-000000000001';
      configuration.app = 'planner';
      return binding;
    });
    await reconcileInstallation(p.control, p.acquire, configuration, input);
    expect(p.apply.mock.calls[0]?.[0].deliveryId).toBe(deliveryId);
  });
});
