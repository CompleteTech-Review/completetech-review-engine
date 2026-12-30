import { describe, expect, it, vi } from 'vitest';
import {
  decidePlannerApproval,
  type PlannerApprovalAuditRecord,
  type PlannerApprovalPermission,
} from '../src/planner-approval-decision.js';
import type { ReceiptBinding } from '../src/partial-write-receipt.js';

const binding: ReceiptBinding = {
  repository: 'acme/widgets',
  session: 'session-17',
  version: 4,
  digest: 'a'.repeat(64),
};
const writer: PlannerApprovalPermission = {
  status: 'available',
  actorId: 'user-9',
  repository: binding.repository,
  permission: 'write',
  observedAtMs: 1000,
};

function setup(
  overrides: {
    actorId?: string;
    requestedBinding?: ReceiptBinding;
    currentBinding?: ReceiptBinding;
    permission?: PlannerApprovalPermission;
    recordAudit?: (record: PlannerApprovalAuditRecord) => Promise<void>;
  } = {},
) {
  const recordAudit = overrides.recordAudit ?? vi.fn(async () => {});
  const input = {
    actorId: overrides.actorId ?? 'user-9',
    requestedBinding: overrides.requestedBinding ?? binding,
    currentBinding: overrides.currentBinding ?? binding,
    permission: overrides.permission ?? writer,
    recordAudit,
  };
  return { input, recordAudit };
}

describe('decidePlannerApproval', () => {
  it('approves an exact current draft for a same-actor repository writer after audit', async () => {
    const { input, recordAudit } = setup();
    await expect(decidePlannerApproval(input)).resolves.toEqual({
      status: 'approved',
      actorId: 'user-9',
      binding,
    });
    expect(recordAudit).toHaveBeenCalledWith({
      actorId: 'user-9',
      binding,
      outcome: 'approved',
      permission: {
        status: 'available',
        actorId: 'user-9',
        repository: 'acme/widgets',
        permission: 'write',
        observedAtMs: 1000,
      },
    });
  });

  it('denies an issue author whose current permission is read', async () => {
    const { input, recordAudit } = setup({ permission: { ...writer, permission: 'read' } });
    await expect(decidePlannerApproval(input)).resolves.toEqual({
      status: 'denied',
      approval: null,
    });
    expect(recordAudit).toHaveBeenCalledOnce();
  });

  it('denies stale versions and changed digests', async () => {
    for (const currentBinding of [
      { ...binding, version: binding.version + 1 },
      { ...binding, digest: 'b'.repeat(64) },
    ]) {
      const { input } = setup({ currentBinding });
      await expect(decidePlannerApproval(input)).resolves.toEqual({
        status: 'denied',
        approval: null,
      });
    }
  });

  it('denies permission evidence for a swapped actor or repository', async () => {
    for (const permission of [
      { ...writer, actorId: 'other-user' },
      { ...writer, repository: 'acme/other' },
    ]) {
      const { input } = setup({ permission });
      await expect(decidePlannerApproval(input)).resolves.toEqual({
        status: 'denied',
        approval: null,
      });
    }
  });

  it('denies unavailable permission evidence and records only its bounded status', async () => {
    const { input, recordAudit } = setup({ permission: { status: 'unavailable' } });
    await expect(decidePlannerApproval(input)).resolves.toEqual({
      status: 'denied',
      approval: null,
    });
    expect(recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: 'denied',
        permission: {
          status: 'unavailable',
          actorId: null,
          repository: null,
          permission: null,
          observedAtMs: null,
        },
      }),
    );
  });

  it('returns no usable approval when audit persistence rejects', async () => {
    const { input } = setup({
      recordAudit: vi.fn(async () => {
        throw new Error('audit unavailable');
      }),
    });
    await expect(decidePlannerApproval(input)).resolves.toEqual({
      status: 'unavailable',
      approval: null,
    });
  });

  it('does not include raw comment text in the audit record', async () => {
    const { input, recordAudit } = setup({
      requestedBinding: { ...binding, digest: 'c'.repeat(64) },
      currentBinding: binding,
    });
    await decidePlannerApproval(input);
    const event = vi.mocked(recordAudit).mock.calls[0]![0]!;
    expect(Object.keys(event).sort()).toEqual(['actorId', 'binding', 'outcome', 'permission']);
    expect(JSON.stringify(event)).not.toContain('rawText');
  });
});
