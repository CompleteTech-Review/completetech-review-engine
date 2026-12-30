import { describe, expect, it, vi } from 'vitest';
import {
  createAuthorizedAlertSource,
  type SecurityPermission,
} from '../src/authorized-alert-source.js';
import {
  ingestHeadScanningAlerts,
  type AlertPage,
  type AlertSource,
  type AlertScope,
} from '../src/head-scanning-alerts.js';

const scope: AlertScope = {
  installationId: 1,
  repositoryId: 2,
  headSha: 'a'.repeat(40),
};
const permission: SecurityPermission = { ...scope, security: 'read' };
const observation = {
  ...scope,
  alertNumber: 7,
  toolId: 'scanner',
  ruleId: 'rule',
  message: 'diagnostic',
  severity: 'warning' as const,
  path: 'src/a.ts',
  startLine: 2,
  endLine: 3,
};
const page = (alerts: (typeof observation)[], next: string | null): AlertPage => ({
  ...scope,
  alerts,
  next,
});
const provenance = () => ({ toolName: 'scanner', toolVersion: '1', tier: 1 as const });

const ingest = (
  source: AlertSource,
  permissions: (scope: AlertScope, signal?: AbortSignal) => Promise<SecurityPermission | null>,
  signal?: AbortSignal,
) =>
  ingestHeadScanningAlerts(
    {
      scope,
      permission,
      source: createAuthorizedAlertSource({ scope, permissions, source }),
      toolProvenance: provenance,
    },
    signal,
  );

describe('authorized alert source', () => {
  it('stops before a next-page read when permission is revoked between pages', async () => {
    const read = vi.fn(async (_scope: AlertScope, cursor: string | null) =>
      cursor === null ? page([observation], 'next') : page([], null),
    );
    let checks = 0;
    const permissions = vi.fn(async () => (++checks <= 2 ? permission : null));

    await expect(ingest({ read }, permissions)).rejects.toMatchObject({
      name: 'AlertPermissionUnavailableError',
    });
    expect(read).toHaveBeenCalledTimes(1);
    expect(permissions).toHaveBeenCalledTimes(3);
  });

  it('discards a pending page if permission is revoked while the read is pending', async () => {
    let finishRead!: (result: AlertPage) => void;
    const read = vi.fn(
      () =>
        new Promise<AlertPage>((resolve) => {
          finishRead = resolve;
        }),
    );
    let checks = 0;
    const result = ingest({ read }, async () => (++checks === 1 ? permission : null));
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    finishRead(page([observation], null));

    await expect(result).rejects.toMatchObject({ name: 'AlertPermissionUnavailableError' });
    expect(checks).toBe(2);
  });

  it('rejects an unrelated repository returned by the permission reader before reading', async () => {
    const read = vi.fn(async (_scope: AlertScope, _cursor: string | null) => page([], null));
    await expect(
      ingest({ read }, async () => ({ ...permission, repositoryId: 99 })),
    ).rejects.toMatchObject({ name: 'AlertPermissionUnavailableError' });
    expect(read).not.toHaveBeenCalled();
  });

  it('uses its captured scope if the caller mutates the original scope', async () => {
    const mutableScope = { ...scope };
    const read = vi.fn(async (requested: AlertScope) =>
      page([{ ...observation, ...requested }], null),
    );
    const authorized = createAuthorizedAlertSource({
      scope: mutableScope,
      permissions: async (requested) => ({ ...requested, security: 'read' }),
      source: { read },
    });
    mutableScope.repositoryId = 99;

    const result = await ingestHeadScanningAlerts({
      scope,
      permission,
      source: authorized,
      toolProvenance: provenance,
    });
    expect(result.status).toBe('complete');
    expect(read).toHaveBeenCalledWith(scope, null, undefined);
  });

  it('stops on cancellation without beginning another page read', async () => {
    const controller = new AbortController();
    const read = vi.fn(async () => {
      controller.abort(new Error('cancelled'));
      return page([observation], 'next');
    });
    const permissions = vi.fn(async () => permission);

    await expect(ingest({ read }, permissions, controller.signal)).rejects.toThrow('cancelled');
    expect(read).toHaveBeenCalledTimes(1);
    expect(permissions).toHaveBeenCalledTimes(1);
  });

  it('returns both pages after checking permission before and after each read', async () => {
    const read = vi.fn(async (_scope: AlertScope, cursor: string | null) =>
      cursor === null ? page([observation], 'next') : page([], null),
    );
    const permissions = vi.fn(async () => permission);

    expect(await ingest({ read }, permissions)).toMatchObject({
      status: 'complete',
      alerts: [{ identity: { alertNumber: 7 } }],
    });
    expect(read).toHaveBeenCalledTimes(2);
    expect(permissions).toHaveBeenCalledTimes(4);
  });
});
