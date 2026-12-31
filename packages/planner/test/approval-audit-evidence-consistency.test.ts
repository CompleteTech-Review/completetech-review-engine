import { describe, expect, it, vi } from 'vitest';
import {
  decidePlannerApproval,
  type PlannerApprovalAuditRecord,
} from '../src/planner-approval-decision.js';
import type { ReceiptBinding } from '../src/partial-write-receipt.js';

const binding: ReceiptBinding = {
  repository: 'acme/widgets',
  session: 'session-17',
  version: 4,
  digest: 'a'.repeat(64),
};
type Permission =
  | {
      status: 'available';
      actorId: string;
      repository: string;
      permission: unknown;
      observedAtMs: number;
    }
  | { status: 'unavailable' };
function setup(
  overrides: Partial<{
    actorId: string;
    requestedBinding: ReceiptBinding;
    currentBinding: ReceiptBinding;
    permission: Permission;
    recordAudit: (record: PlannerApprovalAuditRecord) => Promise<void>;
  }> = {},
) {
  const recordAudit = overrides.recordAudit ?? vi.fn(async () => {});
  return {
    input: {
      actorId: overrides.actorId ?? 'user-9',
      requestedBinding: overrides.requestedBinding ?? { ...binding },
      currentBinding: overrides.currentBinding ?? { ...binding },
      permission: overrides.permission ?? {
        status: 'available' as const,
        actorId: 'user-9',
        repository: binding.repository,
        permission: 'write',
        observedAtMs: 1000,
      },
      recordAudit,
    },
    recordAudit,
  };
}

describe('approval audit evidence consistency', () => {
  it('uses changing permission properties only once for decision and audit', async () => {
    let reads = 0;
    const permission = {
      status: 'available' as const,
      actorId: 'user-9',
      repository: binding.repository,
      permission: 'write',
      observedAtMs: 1000,
    };
    const changing = new Proxy(permission, {
      get(target, key, receiver) {
        if (key === 'permission' && ++reads > 1) return 'read';
        return Reflect.get(target, key, receiver);
      },
    });
    const { input, recordAudit } = setup({ permission: changing });
    const decision = await decidePlannerApproval(input);
    const event = vi.mocked(recordAudit).mock.calls[0]![0]!;
    expect(decision).toEqual({
      status: 'approved',
      actorId: event.actorId,
      binding: event.binding,
    });
    expect(event.permission.permission).toBe('write');
    expect(reads).toBe(1);
  });

  it('projects an oversized unknown permission string to null', async () => {
    const { input, recordAudit } = setup({
      permission: {
        status: 'available',
        actorId: 'user-9',
        repository: binding.repository,
        permission: 'x'.repeat(100_000),
        observedAtMs: 1000,
      },
    });
    expect(await decidePlannerApproval(input)).toEqual({ status: 'denied', approval: null });
    expect(vi.mocked(recordAudit).mock.calls[0]![0]!.permission.permission).toBeNull();
  });

  it('retains bounded read-only denial evidence and nulls invalid observation times', async () => {
    for (const observedAtMs of [
      1000,
      -1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      const { input, recordAudit } = setup({
        permission: {
          status: 'available',
          actorId: 'user-9',
          repository: binding.repository,
          permission: 'read',
          observedAtMs,
        },
      });
      expect(await decidePlannerApproval(input)).toEqual({ status: 'denied', approval: null });
      const evidence = vi.mocked(recordAudit).mock.calls[0]![0]!.permission;
      expect(evidence.permission).toBe('read');
      expect(evidence.observedAtMs).toBe(
        Number.isSafeInteger(observedAtMs) && observedAtMs >= 0 ? observedAtMs : null,
      );
    }
  });

  it('aligns an exact matching writer approval with its audit record', async () => {
    const { input, recordAudit } = setup();
    const decision = await decidePlannerApproval(input);
    const event = vi.mocked(recordAudit).mock.calls[0]![0]!;
    expect(decision).toEqual({
      status: 'approved',
      actorId: event.actorId,
      binding: event.binding,
    });
    expect(event.permission.actorId).toBe(event.actorId);
    expect(event.permission.repository).toBe(event.binding?.repository);
  });

  it('denies a stale draft and never returns approval after audit rejection', async () => {
    const stale = setup({ currentBinding: { ...binding, version: binding.version + 1 } });
    expect(await decidePlannerApproval(stale.input)).toEqual({ status: 'denied', approval: null });
    const rejected = setup({
      recordAudit: vi.fn(async () => {
        throw new Error('audit unavailable');
      }),
    });
    expect(await decidePlannerApproval(rejected.input)).toEqual({
      status: 'unavailable',
      approval: null,
    });
    const event = vi.mocked(rejected.recordAudit).mock.calls[0]![0]!;
    expect(event.outcome).toBe('approved');
    expect(event.actorId).toBe('user-9');
    expect(event.binding).toEqual(binding);
  });
});
