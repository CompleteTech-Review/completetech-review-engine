import { describe, expect, it } from 'vitest';
import { projectPartialWriteReceipt, type ReceiptEvidence } from '../src/partial-write-receipt.js';
import { projectPlannerPartialStatus } from '../src/planner-partial-status.js';
import type { DiffEntry } from '../src/plan-object-diff.js';

const binding = { repository: 'repo', session: 'session', version: 1, digest: 'draft' };
const simplePlan: DiffEntry[] = [
  { key: 'issue:one', digest: 'one', action: 'create' },
  { key: 'label:two', digest: 'two', action: 'no_op', id: 'label-two' },
];

const read = (key: DiffEntry['key'], id: string, digest: string): ReceiptEvidence => ({
  binding,
  type: 'read_back',
  key,
  observation: { key, id, digest },
});

describe('partial receipt value ownership', () => {
  it('captures validated values once and emits only the action-specific plan shape', () => {
    let digestReads = 0;
    let actionReads = 0;
    let planIdReads = 0;
    let observationIdReads = 0;
    const create = {
      key: 'issue:one',
      get digest() {
        digestReads++;
        return digestReads === 1 ? 'one' : 'changed';
      },
      get action() {
        actionReads++;
        return actionReads === 1 ? 'create' : 'update';
      },
      get id() {
        planIdReads++;
        return 'unused-caller-id';
      },
      extra: 'caller-owned',
    } as unknown as DiffEntry;
    const observation = {
      key: 'issue:one',
      get id() {
        observationIdReads++;
        return observationIdReads === 1 ? 'created-id' : 'different-id';
      },
      digest: 'one',
      extra: 'unused-observation-field',
    };
    const evidence = [
      { binding, type: 'begin_write', key: 'issue:one', atMs: 12, extra: true },
      { binding, type: 'read_back', key: 'issue:one', observation },
    ] as unknown as ReceiptEvidence[];

    const receipt = projectPartialWriteReceipt(binding, [create], evidence);

    expect(digestReads).toBe(1);
    expect(actionReads).toBe(1);
    expect(planIdReads).toBe(0);
    expect(observationIdReads).toBe(1);
    expect(receipt.verified).toEqual([
      { key: 'issue:one', id: 'created-id', digest: 'one', action: 'create', startedAtMs: 12 },
    ]);
    expect(Object.keys(receipt.verified[0]!).sort()).toEqual([
      'action',
      'digest',
      'id',
      'key',
      'startedAtMs',
    ]);
  });

  it('rejects missing plan and evidence array elements', () => {
    const sparsePlan = new Array(1) as DiffEntry[];
    const sparseEvidence = new Array(1) as ReceiptEvidence[];
    expect(() => projectPartialWriteReceipt(binding, sparsePlan, [])).toThrow('plan entry');
    expect(() => projectPartialWriteReceipt(binding, simplePlan, sparseEvidence)).toThrow(
      'evidence',
    );
  });

  it('does not retain caller plan extras and rejects duplicate observation identities', () => {
    const callerPlan = [
      { key: 'issue:one', digest: 'one', action: 'create', extra: 'drop-me' },
      { key: 'label:two', digest: 'two', action: 'create', extra: 'drop-me-too' },
    ] as unknown as DiffEntry[];
    const evidence: ReceiptEvidence[] = [
      { binding, type: 'begin_write', key: 'issue:one', atMs: 1 },
      read('issue:one', 'same-id', 'one'),
      { binding, type: 'begin_write', key: 'label:two', atMs: 2 },
      read('label:two', 'same-id', 'two'),
    ];
    expect(() => projectPartialWriteReceipt(binding, callerPlan, evidence)).toThrow('identity');
  });

  it('keeps an ambiguous write pending until matching evidence arrives and replays consistent totals', () => {
    const start: ReceiptEvidence = {
      binding,
      type: 'begin_write',
      key: 'issue:one',
      atMs: 10,
    };
    const mismatch = read('issue:one', 'created-id', 'stale');
    const ambiguous = projectPartialWriteReceipt(binding, simplePlan, [start, mismatch]);
    expect(ambiguous.pending).toEqual([simplePlan[0]]);
    expect(ambiguous.remaining).toEqual([simplePlan[1]]);
    expect(ambiguous.firstUnresolved).toEqual({
      entry: simplePlan[0],
      status: 'pending_readback',
    });

    const replayEvidence = [start, mismatch, read('issue:one', 'created-id', 'one')];
    const replayed = projectPartialWriteReceipt(binding, simplePlan, replayEvidence);
    const status = projectPlannerPartialStatus({
      binding,
      plan: simplePlan,
      evidence: replayEvidence,
    });
    expect(replayed.counts).toEqual({ create: 1, update: 0, no_op: 0 });
    expect(replayed.pending).toEqual([]);
    expect(replayed.remaining).toEqual([simplePlan[1]]);
    expect(replayed.firstUnresolved).toEqual({ entry: simplePlan[1], status: 'remaining' });
    expect(status.counts).toEqual(replayed.counts);
    expect(status.totals).toEqual({ verified: 1, pending: 0, remaining: 1 });
    expect(status.next).toEqual({ label: 'Label 1', status: 'not started' });
  });
});
