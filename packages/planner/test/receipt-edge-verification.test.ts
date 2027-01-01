import { describe, expect, it } from 'vitest';
import { prepareEdgeInventoryHandoff } from '../src/edge-inventory-handoff.js';
import { renderReceiptEdgeVerificationComment } from '../src/receipt-edge-verification.js';
import type { ReceiptEdgeVerificationInput } from '../src/receipt-edge-verification.js';
import type { ReceiptBinding, ReceiptEvidence } from '../src/partial-write-receipt.js';
import type { EdgeInventory, PlannedEdge } from '../src/plan-edge-ordering.js';
import type { DiffEntry } from '../src/plan-object-diff.js';

const binding: ReceiptBinding = {
  repository: 'acme/repo',
  session: 's1',
  version: 1,
  digest: 'd1',
};
const edge: PlannedEdge = { kind: 'blocked_by', from: 'issue:a', to: 'issue:b' };
const issuePlan: DiffEntry[] = [
  { key: 'issue:a', digest: 'a', action: 'no_op', id: 'A' },
  { key: 'issue:b', digest: 'b', action: 'no_op', id: 'B' },
];
const plan: DiffEntry[] = [
  ...issuePlan,
  { key: 'blocked_by:custom-edge-key', digest: 'edge', action: 'no_op', id: 'edge-id' },
];
const evidence: ReceiptEvidence[] = plan.map((entry) => ({
  binding,
  type: 'read_back',
  key: entry.key,
  observation: {
    key: entry.key,
    id: entry.action === 'no_op' ? entry.id! : 'created',
    digest: entry.digest,
  },
}));
const emptyInventory: EdgeInventory = { repository: 'acme/repo', complete: true, edges: [] };

function input(inventory: EdgeInventory = emptyInventory): ReceiptEdgeVerificationInput {
  return {
    comment: {
      binding,
      approvedBinding: binding,
      plan,
      evidence,
      approvedCounts: { issue: 2, label: 0, milestone: 0, sub_issue: 0, blocked_by: 1 },
      issueNumbers: [
        { key: 'issue:a', number: 10 },
        { key: 'issue:b', number: 11 },
      ],
      ready: 2,
      projectUrl: 'https://github.com/orgs/acme/projects/1',
      firstViewUrl: 'https://github.com/orgs/acme/projects/1/views/1',
    },
    handoff: prepareEdgeInventoryHandoff(
      binding,
      issuePlan,
      evidence.slice(0, 2),
      [edge],
      emptyInventory,
    ),
    approvedEdges: [edge],
    edgeMappings: [{ key: 'blocked_by:custom-edge-key', edge }],
    inventory,
  };
}

describe('receipt edge verification', () => {
  it('rejects swapped endpoints even when the relationship count is unchanged', () => {
    expect(() =>
      renderReceiptEdgeVerificationComment(
        input({
          ...emptyInventory,
          edges: [{ kind: 'blocked_by', from: 'B', to: 'A' }],
        }),
      ),
    ).toThrow();
  });

  it('allows unrelated links and renders after a complete directed reread', () => {
    const complete: EdgeInventory = {
      ...emptyInventory,
      edges: [
        { kind: 'blocked_by', from: 'A', to: 'B' },
        { kind: 'sub_issue', from: 'X', to: 'Y' },
      ],
    };
    const rendered = renderReceiptEdgeVerificationComment(input(complete));
    expect(rendered).toContain('Blocked-by links: 1');
    expect(renderReceiptEdgeVerificationComment(input(complete))).toBe(rendered);
  });

  it('rejects missing issue identities and incomplete inventory', () => {
    const missing = input();
    expect(() =>
      renderReceiptEdgeVerificationComment({
        ...missing,
        handoff: { ...missing.handoff, identities: missing.handoff.identities.slice(0, 1) },
      }),
    ).toThrow(/identity|endpoint/i);
    expect(() =>
      renderReceiptEdgeVerificationComment(
        input({ repository: 'acme/repo', complete: false as true, edges: [] }),
      ),
    ).toThrow(/complete/i);
  });

  it('withholds the final comment while an approved edge is outstanding', () => {
    expect(() => renderReceiptEdgeVerificationComment(input())).toThrow(/incomplete/i);
  });

  it('requires the caller mapping to cover exactly the verified relationship keys and edges', () => {
    const base = input({ ...emptyInventory, edges: [{ kind: 'blocked_by', from: 'A', to: 'B' }] });
    expect(() =>
      renderReceiptEdgeVerificationComment({
        ...base,
        edgeMappings: [{ key: 'blocked_by:other', edge }],
      }),
    ).toThrow(/mapping|coverage/i);
  });
});
