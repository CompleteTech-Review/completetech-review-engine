import { describe, expect, it } from 'vitest';
import {
  renderReceiptNumberReadbackComment,
  type IssueNumberObservation,
  type ReceiptNumberReadbackInput,
} from '../src/receipt-number-readback.js';
import type { DiffEntry } from '../src/plan-object-diff.js';
import type { ReceiptEvidence } from '../src/partial-write-receipt.js';
import type { ProposedItem } from '../src/plan-triage.js';

const binding = { repository: 'repo', session: 'session', version: 2, digest: 'draft-v2' };

const plan: DiffEntry[] = [
  { key: 'issue:alpha', digest: 'alpha', action: 'create' },
  { key: 'issue:beta', digest: 'beta', action: 'no_op', id: 'id-beta' },
  { key: 'issue:gamma', digest: 'gamma', action: 'update', id: 'id-gamma' },
  { key: 'issue:delta', digest: 'delta', action: 'create' },
  { key: 'label:ready', digest: 'label', action: 'create' },
  { key: 'blocked_by:alpha-beta', digest: 'edge', action: 'no_op', id: 'edge-id' },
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
      id: entry.action === 'create' ? `id-created-${index}` : entry.id,
    },
  },
]);

const triage: ProposedItem[] = [
  { key: 'issue:alpha', priority: 'P1', readiness: 'Ready', size: 'S', blockedBy: [] },
  {
    key: 'issue:beta',
    priority: 'P2',
    readiness: 'Blocked',
    readinessNote: 'Waiting on alpha',
    size: 'M',
    blockedBy: ['issue:alpha'],
  },
  { key: 'issue:gamma', priority: 'P1', readiness: 'Ready', size: 'S', blockedBy: [] },
  {
    key: 'issue:delta',
    priority: 'P3',
    readiness: 'Blocked',
    readinessNote: 'Waiting on gamma',
    size: 'L',
    blockedBy: ['issue:gamma'],
  },
];

const issueNumberReadbacks: IssueNumberObservation[] = [
  { binding, key: 'issue:delta', readbackId: 'id-created-3', number: 15 },
  { binding, key: 'issue:beta', readbackId: 'id-beta', number: 11 },
  { binding, key: 'issue:alpha', readbackId: 'id-created-0', number: 10 },
  { binding, key: 'issue:gamma', readbackId: 'id-gamma', number: 12 },
];

const input: ReceiptNumberReadbackInput = {
  binding,
  approvedBinding: binding,
  plan,
  evidence,
  approvedCounts: { issue: 4, label: 1, milestone: 0, sub_issue: 0, blocked_by: 1 },
  triage,
  readiness: [
    { binding, key: 'issue:alpha', readbackId: 'id-created-0', readiness: 'Ready' },
    { binding, key: 'issue:beta', readbackId: 'id-beta', readiness: 'Blocked' },
    { binding, key: 'issue:gamma', readbackId: 'id-gamma', readiness: 'Ready' },
    { binding, key: 'issue:delta', readbackId: 'id-created-3', readiness: 'Blocked' },
  ],
  issueNumberReadbacks,
  projectUrl: 'https://github.com/orgs/example/projects/1',
  firstViewUrl: 'https://github.com/orgs/example/projects/1/views/1',
};

describe('receipt number readback composition', () => {
  it('derives sorted issue number ranges and preserves ready counts across created, updated and reused issues', () => {
    const snapshot = structuredClone(input);
    const text = renderReceiptNumberReadbackComment(input);
    expect(text).toContain('## Planning complete');
    expect(text).toContain('Created: 3; Updated: 1; Reused unchanged: 2');
    expect(text).toContain('Issues: 4; Labels: 1; Milestones: 0');
    expect(text).toContain('Sub-issue links: 0; Blocked-by links: 1');
    expect(text).toContain('Issue numbers: #10–#12, #15');
    expect(text).toContain('Ready issues: 2 of 4');
    expect(text).toContain(input.projectUrl);
    expect(text).toContain(input.firstViewUrl);
    expect(input).toEqual(snapshot);
  });

  it('rejects swapped object IDs between two verified issues', () => {
    expect(() =>
      renderReceiptNumberReadbackComment({
        ...input,
        issueNumberReadbacks: [
          { binding, key: 'issue:alpha', readbackId: 'id-beta', number: 10 },
          { binding, key: 'issue:beta', readbackId: 'id-created-0', number: 11 },
          { binding, key: 'issue:gamma', readbackId: 'id-gamma', number: 12 },
          { binding, key: 'issue:delta', readbackId: 'id-created-3', number: 15 },
        ],
      }),
    ).toThrow(/readback identity|object ID|mismatch/i);
  });

  it('rejects stale draft versions and mismatched receipt bindings', () => {
    expect(() =>
      renderReceiptNumberReadbackComment({
        ...input,
        issueNumberReadbacks: [
          { ...issueNumberReadbacks[0]!, binding: { ...binding, version: 1 } },
          ...issueNumberReadbacks.slice(1),
        ],
      }),
    ).toThrow(/binding/i);
    expect(() =>
      renderReceiptNumberReadbackComment({
        ...input,
        issueNumberReadbacks: [
          { ...issueNumberReadbacks[0]!, binding: { ...binding, digest: 'stale-digest' } },
          ...issueNumberReadbacks.slice(1),
        ],
      }),
    ).toThrow(/binding/i);
    expect(() =>
      renderReceiptNumberReadbackComment({
        ...input,
        issueNumberReadbacks: [
          { ...issueNumberReadbacks[0]!, binding: { ...binding, repository: 'other-repo' } },
          ...issueNumberReadbacks.slice(1),
        ],
      }),
    ).toThrow(/binding/i);
    expect(() =>
      renderReceiptNumberReadbackComment({
        ...input,
        issueNumberReadbacks: [
          { ...issueNumberReadbacks[0]!, binding: { ...binding, session: 'other-session' } },
          ...issueNumberReadbacks.slice(1),
        ],
      }),
    ).toThrow(/binding/i);
  });

  it('rejects duplicate issue numbers and duplicate issue keys', () => {
    expect(() =>
      renderReceiptNumberReadbackComment({
        ...input,
        issueNumberReadbacks: [
          { ...issueNumberReadbacks[0]!, number: 10 },
          ...issueNumberReadbacks.slice(1),
        ],
      }),
    ).toThrow(/duplicate|number/i);
    expect(() =>
      renderReceiptNumberReadbackComment({
        ...input,
        issueNumberReadbacks: [
          issueNumberReadbacks[0]!,
          issueNumberReadbacks[0]!,
          ...issueNumberReadbacks.slice(2),
        ],
      }),
    ).toThrow(/duplicate|issue/i);
  });

  it('rejects extra label or relationship entries and unknown issue keys', () => {
    expect(() =>
      renderReceiptNumberReadbackComment({
        ...input,
        issueNumberReadbacks: [
          ...issueNumberReadbacks,
          { binding, key: 'label:ready', readbackId: 'id-created-4', number: 20 },
        ],
      }),
    ).toThrow(/invalid|coverage/i);
    expect(() =>
      renderReceiptNumberReadbackComment({
        ...input,
        issueNumberReadbacks: [
          ...issueNumberReadbacks,
          { binding, key: 'blocked_by:alpha-beta', readbackId: 'edge-id', number: 21 },
        ],
      }),
    ).toThrow(/invalid|coverage/i);
    expect(() =>
      renderReceiptNumberReadbackComment({
        ...input,
        issueNumberReadbacks: [
          ...issueNumberReadbacks,
          { binding, key: 'issue:extra', readbackId: 'id-extra', number: 22 },
        ],
      }),
    ).toThrow(/invalid|coverage/i);
  });

  it('rejects missing no-op issue coverage and incomplete readback evidence', () => {
    expect(() =>
      renderReceiptNumberReadbackComment({
        ...input,
        issueNumberReadbacks: issueNumberReadbacks.filter((item) => item.key !== 'issue:beta'),
      }),
    ).toThrow(/coverage/i);
    expect(() =>
      renderReceiptNumberReadbackComment({
        ...input,
        evidence: input.evidence.slice(0, -1),
      }),
    ).toThrow(/incomplete/i);
  });

  it('rejects non-positive, non-integer and invalid readback observation fields', () => {
    for (const badNumber of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() =>
        renderReceiptNumberReadbackComment({
          ...input,
          issueNumberReadbacks: [
            { ...issueNumberReadbacks[0]!, number: badNumber },
            ...issueNumberReadbacks.slice(1),
          ],
        }),
      ).toThrow(/number/i);
    }
    expect(() =>
      renderReceiptNumberReadbackComment({
        ...input,
        issueNumberReadbacks: [
          { ...issueNumberReadbacks[0]!, readbackId: '' },
          ...issueNumberReadbacks.slice(1),
        ],
      }),
    ).toThrow(/invalid|readback/i);
    expect(() =>
      renderReceiptNumberReadbackComment({
        ...input,
        issueNumberReadbacks: null as unknown as IssueNumberObservation[],
      }),
    ).toThrow(/invalid/i);
  });
});
