import { describe, expect, it, vi } from 'vitest';
import { driveApprovedProjectPartialWriteReceipt } from '../src/approved-paced-write-guard.js';
import type { ReceiptBinding, ReceiptEvidence } from '../src/partial-write-receipt.js';
import type { DiffEntry } from '../src/plan-object-diff.js';

const binding: ReceiptBinding = {
  repository: 'repo',
  session: 'session',
  version: 4,
  digest: 'same-digest',
};
const plan: DiffEntry[] = [{ key: 'label:approved', digest: 'label-digest', action: 'create' }];
const approval = (forBinding = binding, forPlan = plan, mode: 'write' | 'dry_run' = 'write') => ({
  acknowledged: true as const,
  binding: forBinding,
  plan: forPlan,
  mode,
});

function fixture() {
  let currentBinding = { ...binding };
  let now = 0;
  const objects = new Map<string, { key: DiffEntry['key']; id: string; digest: string }>();
  const storedEvidence: ReceiptEvidence[] = [];
  const persistEvidence = vi.fn(async (event: ReceiptEvidence) => {
    storedEvidence.push(event);
  });
  const write = vi.fn(async (entry: DiffEntry) => {
    if (entry.action !== 'no_op') {
      objects.set(entry.key, {
        key: entry.key,
        id: entry.action === 'create' ? 'object-1' : entry.id,
        digest: entry.digest,
      });
    }
  });
  const readBack = vi.fn(async (key: DiffEntry['key']) => objects.get(key) ?? null);
  const waitUntil = vi.fn(async (deadline: number) => {
    now = Math.max(now, deadline);
  });
  const readCurrentBinding = vi.fn(async () => ({ ...currentBinding }));
  const input = (selectedApproval: ReturnType<typeof approval> | null = approval()) => ({
    binding,
    plan,
    evidence: [] as ReceiptEvidence[],
    approval: selectedApproval,
    readCurrentBinding,
    ports: { persistEvidence, write, readBack, clock: { now: () => now, waitUntil } },
    notBeforeMs: 10,
  });
  return {
    input,
    persistEvidence,
    write,
    readBack,
    waitUntil,
    readCurrentBinding,
    storedEvidence,
    changeBinding(next: ReceiptBinding) {
      currentBinding = { ...next };
    },
  };
}

describe('approved paced write guard', () => {
  it('performs zero writes and does not inspect current state without acknowledged approval', async () => {
    const f = fixture();
    const result = await driveApprovedProjectPartialWriteReceipt(f.input(null));
    expect(result.status).toBe('approval_required');
    expect(f.write).not.toHaveBeenCalled();
    expect(f.readCurrentBinding).not.toHaveBeenCalled();
    expect(f.persistEvidence).not.toHaveBeenCalled();
  });

  it('rejects an approval for an old version even when the digest is unchanged', async () => {
    const f = fixture();
    const old = { ...binding, version: binding.version - 1 };
    const result = await driveApprovedProjectPartialWriteReceipt(f.input(approval(old)));
    expect(result.status).toBe('approval_required');
    expect(f.write).not.toHaveBeenCalled();
  });

  it('returns a dry-run receipt without invoking mutation or evidence ports', async () => {
    const f = fixture();
    const result = await driveApprovedProjectPartialWriteReceipt(
      f.input(approval(binding, plan, 'dry_run')),
    );
    expect(result.status).toBe('dry_run');
    expect(result.receipt.remaining).toEqual(plan);
    expect(f.write).not.toHaveBeenCalled();
    expect(f.persistEvidence).not.toHaveBeenCalled();
    expect(f.readCurrentBinding).not.toHaveBeenCalled();
  });

  it('stops if the draft revision changes during pacing', async () => {
    const f = fixture();
    f.waitUntil.mockImplementationOnce(async () => {
      f.changeBinding({ ...binding, version: binding.version + 1 });
    });
    const result = await driveApprovedProjectPartialWriteReceipt(f.input());
    expect(result.status).toBe('binding_changed');
    expect(result.evidence).toEqual([]);
    expect(f.write).not.toHaveBeenCalled();
    expect(f.persistEvidence).not.toHaveBeenCalled();
  });

  it('runs an approved diff and preserves durable evidence for receipt projection', async () => {
    const f = fixture();
    const result = await driveApprovedProjectPartialWriteReceipt(f.input());
    expect(result.status).toBe('completed');
    expect(result.receipt.counts).toEqual({ create: 1, update: 0, no_op: 0 });
    expect(result.receipt.firstUnresolved).toBeNull();
    expect(f.write).toHaveBeenCalledTimes(1);
    expect(f.storedEvidence).toEqual(result.evidence);
  });

  it('requires a fresh approval when retrying against a new version', async () => {
    const f = fixture();
    const newBinding = { ...binding, version: binding.version + 1 };
    f.changeBinding(newBinding);
    const retryInput = { ...f.input(), binding: newBinding };
    const denied = await driveApprovedProjectPartialWriteReceipt(retryInput);
    expect(denied.status).toBe('approval_required');
    expect(f.write).not.toHaveBeenCalled();

    const approvedRetry = await driveApprovedProjectPartialWriteReceipt({
      ...retryInput,
      approval: approval(newBinding),
    });
    expect(approvedRetry.status).toBe('completed');
    expect(f.write).toHaveBeenCalledTimes(1);
  });
});
