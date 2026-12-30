import { describe, expect, it, vi } from 'vitest';
import {
  createLocalConditionalDeletionAdapter,
  runRawContentRetentionPass,
  type RawContentObject,
} from '../src/raw-content-retention.js';

const now = new Date('2026-12-30T12:00:00.000Z');
const object = (overrides: Partial<RawContentObject> = {}): RawContentObject => ({
  tenantId: 'tenant-a',
  objectName: 'shared-name',
  version: 'v1',
  createdAt: '2026-11-30T12:00:00.000Z',
  classification: 'raw_code',
  ...overrides,
});
const setup = (objects: RawContentObject[], retentionDays = 30) => {
  const adapter = createLocalConditionalDeletionAdapter(objects);
  for (const item of objects) {
    adapter.setDecision(item.tenantId, item.objectName, {
      authorized: true,
      onHold: false,
      retentionDays,
    });
  }
  return {
    adapter,
    run: (tenants: string[] = ['tenant-a']) =>
      runRawContentRetentionPass({
        tenants,
        retentionDays,
        now: () => now,
        inventory: adapter,
        deletion: adapter,
        decide: (current) =>
          Promise.resolve(adapter.getDecision(current.tenantId, current.objectName)),
      }),
  };
};

describe('raw content retention pass', () => {
  it('expires at the exact UTC day boundary and retains newer objects', async () => {
    const { run, adapter } = setup([
      object(),
      object({ objectName: 'newer', createdAt: '2026-11-30T12:00:00.001Z' }),
    ]);
    await expect(run()).resolves.toEqual({ examined: 2, removed: 1, retained: 1, failed: 0 });
    expect(adapter.snapshot()).toHaveLength(1);
  });

  it('does not remove an object twice on a repeated daily pass', async () => {
    const { run } = setup([object()]);
    await expect(run()).resolves.toEqual({ examined: 1, removed: 1, retained: 0, failed: 0 });
    await expect(run()).resolves.toEqual({ examined: 0, removed: 0, retained: 0, failed: 0 });
  });

  it('rechecks a newly introduced hold at conditional deletion time', async () => {
    const { adapter } = setup([object()]);
    const inventory = {
      async list(tenantId: string) {
        const snapshot = await adapter.list(tenantId);
        adapter.setDecision('tenant-a', 'shared-name', {
          authorized: true,
          onHold: true,
          retentionDays: 30,
        });
        return snapshot;
      },
    };
    await expect(
      runRawContentRetentionPass({
        tenants: ['tenant-a'],
        retentionDays: 30,
        now: () => now,
        inventory,
        deletion: adapter,
        decide: (current) =>
          Promise.resolve(adapter.getDecision(current.tenantId, current.objectName)),
      }),
    ).resolves.toEqual({ examined: 1, removed: 0, retained: 1, failed: 0 });
    expect(adapter.snapshot()).toHaveLength(1);
  });

  it('keeps normalized findings, protected history, and unknown classifications', async () => {
    const { run, adapter } = setup([
      object({ classification: 'normalized_finding' }),
      object({ objectName: 'history', classification: 'protected_history' }),
      object({ objectName: 'unknown', classification: 'unknown' }),
    ]);
    await expect(run()).resolves.toEqual({ examined: 3, removed: 0, retained: 3, failed: 0 });
    expect(adapter.snapshot()).toHaveLength(3);
  });

  it('fails closed on missing authorization and isolates identical names across tenants', async () => {
    const { adapter, run } = setup([object(), object({ tenantId: 'tenant-b' })]);
    adapter.setDecision('tenant-a', 'shared-name', null);
    await expect(run(['tenant-a', 'tenant-b'])).resolves.toEqual({
      examined: 2,
      removed: 1,
      retained: 1,
      failed: 0,
    });
    expect(adapter.snapshot()).toEqual([expect.objectContaining({ tenantId: 'tenant-a' })]);
  });

  it('blocks changed versions and counts adapter failures without stopping the pass', async () => {
    const { adapter } = setup([object(), object({ objectName: 'failure' })]);
    adapter.replace(object({ version: 'v2' }));
    const originalDelete = adapter.deleteIfCurrent.bind(adapter);
    const deletion = {
      deleteIfCurrent: vi.fn(async (candidate, decide) => {
        if (candidate.objectName === 'failure') throw new Error('private path detail');
        return originalDelete(candidate, decide);
      }),
    };
    const report = await runRawContentRetentionPass({
      tenants: ['tenant-a'],
      retentionDays: 30,
      now: () => now,
      inventory: adapter,
      deletion,
      decide: (current) =>
        Promise.resolve(adapter.getDecision(current.tenantId, current.objectName)),
    });
    expect(report).toEqual({ examined: 2, removed: 0, retained: 1, failed: 1 });
    expect(JSON.stringify(report)).not.toContain('shared-name');
    expect(JSON.stringify(report)).not.toContain('tenant-a');
  });
});
