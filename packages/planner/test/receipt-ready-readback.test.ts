import { describe, expect, it } from 'vitest';
import {
  renderReceiptReadyReadbackComment,
  type ReceiptReadyReadbackInput,
} from '../src/receipt-ready-readback.js';
import type { DiffEntry } from '../src/plan-object-diff.js';
import type { ReceiptEvidence } from '../src/partial-write-receipt.js';
import type { ProposedItem } from '../src/plan-triage.js';

const binding = { repository: 'repo', session: 'session', version: 1, digest: 'draft' };
const plan: DiffEntry[] = [
  { key: 'issue:a', digest: 'a', action: 'create' },
  { key: 'issue:b', digest: 'b', action: 'no_op', id: 'id-b' },
  { key: 'label:ready', digest: 'label', action: 'create' },
  { key: 'blocked_by:a-b', digest: 'edge', action: 'no_op', id: 'edge-id' },
];
const evidence: ReceiptEvidence[] = plan.flatMap((entry, index) => [
  ...(entry.action === 'no_op'
    ? []
    : [{ binding, key: entry.key, type: 'begin_write' as const, atMs: index }]),
  {
    binding,
    key: entry.key,
    type: 'read_back' as const,
    observation: {
      key: entry.key,
      digest: entry.digest,
      id: entry.action === 'create' ? `id-${index}` : entry.id,
    },
  },
]);
const triage: ProposedItem[] = [
  { key: 'issue:a', priority: 'P1', readiness: 'Ready', size: 'S', blockedBy: [] },
  {
    key: 'issue:b',
    priority: 'P2',
    readiness: 'Blocked',
    readinessNote: 'Waiting on issue a',
    size: 'M',
    blockedBy: ['issue:a'],
  },
];
const input: ReceiptReadyReadbackInput = {
  binding,
  approvedBinding: binding,
  plan,
  evidence,
  approvedCounts: { issue: 2, label: 1, milestone: 0, sub_issue: 0, blocked_by: 1 },
  issueNumbers: [
    { key: 'issue:a', number: 10 },
    { key: 'issue:b', number: 12 },
  ],
  triage,
  readiness: [
    { binding, key: 'issue:a', readbackId: 'id-0', readiness: 'Ready' },
    { binding, key: 'issue:b', readbackId: 'id-b', readiness: 'Blocked' },
  ],
  projectUrl: 'https://github.com/orgs/example/projects/1',
  firstViewUrl: 'https://github.com/orgs/example/projects/1/views/1',
};

describe('receipt ready readback composition', () => {
  it('derives mixed readiness from issue triage and keeps verified receipt counts and ranges', () => {
    const text = renderReceiptReadyReadbackComment(input);
    expect(text).toContain('Ready issues: 1 of 2');
    expect(text).toContain('#10, #12');
    expect(text).toContain('Created: 2');
    expect(text).toContain('Reused unchanged: 2');
    expect(text).toContain('Labels: 1');
    expect(text).toContain('Blocked-by links: 1');
  });

  it('rejects duplicate or missing readiness rows', () => {
    expect(() =>
      renderReceiptReadyReadbackComment({
        ...input,
        readiness: [input.readiness[0]!, input.readiness[0]!],
      }),
    ).toThrow();
    expect(() =>
      renderReceiptReadyReadbackComment({ ...input, readiness: input.readiness.slice(0, 1) }),
    ).toThrow();
  });

  it('rejects observations bound to another draft or issue readback identity', () => {
    expect(() =>
      renderReceiptReadyReadbackComment({
        ...input,
        readiness: [
          input.readiness[0]!,
          { ...input.readiness[1]!, binding: { ...binding, digest: 'other-draft' } },
        ],
      }),
    ).toThrow();
    expect(() =>
      renderReceiptReadyReadbackComment({
        ...input,
        readiness: [input.readiness[0]!, { ...input.readiness[1]!, readbackId: 'stale-id' }],
      }),
    ).toThrow();
  });

  it('rejects stale per-issue observations even when their ready total matches', () => {
    expect(() =>
      renderReceiptReadyReadbackComment({
        ...input,
        readiness: [
          { ...input.readiness[0]!, readiness: 'Blocked' },
          { ...input.readiness[1]!, readiness: 'Ready' },
        ],
      }),
    ).toThrow();
  });

  it('rejects incomplete readback and does not count labels or edges as issues', () => {
    expect(() =>
      renderReceiptReadyReadbackComment({ ...input, evidence: input.evidence.slice(0, -1) }),
    ).toThrow();
    expect(() =>
      renderReceiptReadyReadbackComment({
        ...input,
        triage: [...input.triage, { ...triage[0]!, key: 'label:ready' }],
      }),
    ).toThrow();
  });
});
