import { describe, expect, it } from 'vitest';
import { projectPartialWriteReceipt, type ReceiptEvidence } from '../src/partial-write-receipt.js';
import type { DiffEntry } from '../src/plan-object-diff.js';

const binding = { repository: 'repo', session: 'session', version: 1, digest: 'draft' };
const plan: DiffEntry[] = [
  { key: 'label:a', digest: 'a', action: 'create' },
  { key: 'issue:b', digest: 'b', action: 'create' },
  { key: 'milestone:c', digest: 'c', action: 'no_op', id: '3' },
];
const start = (key: DiffEntry['key']): ReceiptEvidence => ({
  binding,
  type: 'begin_write',
  key,
  atMs: 10,
});
const read = (key: DiffEntry['key'], id: string, digest: string): ReceiptEvidence => ({
  binding,
  type: 'read_back',
  key,
  observation: { key, id, digest },
});
const a = read('label:a', '1', 'a');
const b = read('issue:b', '2', 'b');
const c = read('milestone:c', '3', 'c');

describe('partial write receipt', () => {
  it('projects replay after one verified object and keeps a lost create response pending', () => {
    const evidence = [start('label:a'), a, start('issue:b')];
    const snapshot = structuredClone({ binding, plan, evidence });
    const report = projectPartialWriteReceipt(binding, plan, evidence);
    expect(report.verified.map(({ id }) => id)).toEqual(['1']);
    expect(report.counts).toEqual({ create: 1, update: 0, no_op: 0 });
    expect(report.pending.map(({ key }) => key)).toEqual(['issue:b']);
    expect(report.remaining.map(({ key }) => key)).toEqual(['milestone:c']);
    expect(report.firstUnresolved).toEqual({ entry: plan[1], status: 'pending_readback' });
    expect(projectPartialWriteReceipt(binding, plan, evidence)).toEqual(report);
    expect({ binding, plan, evidence }).toEqual(snapshot);
  });

  it('leaves absent or mismatched readback pending and accepts a later matching observation', () => {
    const missing: ReceiptEvidence = {
      binding,
      type: 'read_back',
      key: 'label:a',
      observation: null,
    };
    const wrong = read('label:a', '1', 'wrong');
    const pending = projectPartialWriteReceipt(binding, plan, [start('label:a'), missing, wrong]);
    expect(pending.firstUnresolved?.status).toBe('pending_readback');
    expect(pending.verified).toHaveLength(0);
    expect(
      projectPartialWriteReceipt(binding, plan, [start('label:a'), missing, wrong, a]).verified,
    ).toHaveLength(1);
  });

  it.each(['repository', 'session', 'version', 'digest'] as const)(
    'rejects different %s binding',
    (field) => {
      const bad = {
        ...start('label:a'),
        binding: { ...binding, [field]: field === 'version' ? 2 : 'other' },
      };
      expect(() => projectPartialWriteReceipt(binding, plan, [bad])).toThrow('binding');
    },
  );

  it('deduplicates identical evidence and rejects conflicting identities', () => {
    const result = projectPartialWriteReceipt(binding, plan, [
      start('label:a'),
      start('label:a'),
      a,
      a,
    ]);
    expect(result.verified).toHaveLength(1);
    expect(result.counts.create).toBe(1);
    expect(() =>
      projectPartialWriteReceipt(binding, plan, [
        start('label:a'),
        a,
        start('issue:b'),
        read('issue:b', '1', 'b'),
      ]),
    ).toThrow('identity');
    expect(() =>
      projectPartialWriteReceipt(binding, plan, [
        start('label:a'),
        a,
        read('label:a', 'different', 'a'),
      ]),
    ).toThrow('conflict');
  });

  it('reports all verified entries once and no next entry', () => {
    const result = projectPartialWriteReceipt(binding, plan, [
      start('label:a'),
      a,
      start('issue:b'),
      b,
      c,
    ]);
    expect(result.verified.map(({ id }) => id)).toEqual(['1', '2', '3']);
    expect(result.counts).toEqual({ create: 2, update: 0, no_op: 1 });
    expect(result.pending).toEqual([]);
    expect(result.remaining).toEqual([]);
    expect(result.firstUnresolved).toBeNull();
  });

  it('enforces ordering, started mutations, and existing IDs', () => {
    expect(() => projectPartialWriteReceipt(binding, plan, [a])).toThrow('started');
    expect(() => projectPartialWriteReceipt(binding, plan, [start('issue:b')])).toThrow('order');
    expect(() =>
      projectPartialWriteReceipt(binding, plan, [
        start('label:a'),
        a,
        start('issue:b'),
        b,
        read('milestone:c', 'wrong', 'c'),
      ]),
    ).toThrow('readback');
  });
});

it('requires the expected update identity and rejects conflicting starts and malformed plans', () => {
  const update: DiffEntry[] = [
    { key: 'issue:update', digest: 'v2', action: 'update', id: 'known' },
  ];
  const begun = start('issue:update');
  const result = projectPartialWriteReceipt(binding, update, [
    begun,
    read('issue:update', 'other', 'v2'),
  ]);
  expect(result.pending).toEqual(update);
  expect(
    projectPartialWriteReceipt(binding, update, [begun, read('issue:update', 'known', 'v2')]).counts
      .update,
  ).toBe(1);
  expect(() =>
    projectPartialWriteReceipt(binding, update, [
      begun,
      { ...begun, type: 'begin_write', atMs: 11 },
    ]),
  ).toThrow('conflicting');
  expect(() => projectPartialWriteReceipt(binding, [update[0]!, update[0]!], [])).toThrow(
    'duplicate',
  );
  expect(() => projectPartialWriteReceipt(binding, [], [])).toThrow('plan');
});
