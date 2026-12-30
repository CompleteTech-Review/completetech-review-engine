import { describe, expect, it } from 'vitest';
import { prepareEdgeInventoryHandoff } from '../src/edge-inventory-handoff.js';
import { readbackPlannerEdges } from '../src/planner-edge-readback.js';
import type { ReceiptBinding, ReceiptEvidence } from '../src/partial-write-receipt.js';
import type { EdgeInventory, PlannedEdge } from '../src/plan-edge-ordering.js';
import type { DiffEntry } from '../src/plan-object-diff.js';

const binding: ReceiptBinding = {
  repository: 'acme/repo',
  session: 's1',
  version: 1,
  digest: 'd1',
};
const issuePlan: DiffEntry[] = [
  { key: 'issue:a', digest: 'a', action: 'no_op', id: 'A' },
  { key: 'issue:b', digest: 'b', action: 'no_op', id: 'B' },
  { key: 'issue:c', digest: 'c', action: 'no_op', id: 'C' },
];
const evidence: ReceiptEvidence[] = issuePlan.map((entry) => ({
  binding,
  type: 'read_back',
  key: entry.key,
  observation: {
    key: entry.key,
    id: entry.key.slice('issue:'.length).toUpperCase(),
    digest: entry.digest,
  },
}));
const approved: PlannedEdge[] = [
  { kind: 'sub_issue', from: 'issue:a', to: 'issue:b' },
  { kind: 'blocked_by', from: 'issue:b', to: 'issue:c' },
];
const emptyInventory: EdgeInventory = { repository: 'acme/repo', complete: true, edges: [] };

function handoff(edges = approved) {
  return prepareEdgeInventoryHandoff(binding, issuePlan, evidence, edges, emptyInventory);
}

describe('planner edge readback', () => {
  it('separates a partially applied batch and preserves unrelated relationships', () => {
    const result = readbackPlannerEdges(handoff(), approved, {
      ...emptyInventory,
      edges: [
        { kind: 'sub_issue', from: 'A', to: 'B' },
        { kind: 'blocked_by', from: 'X', to: 'Y' },
      ],
    });
    expect(result).toEqual({
      status: 'ready',
      presentEdges: [{ kind: 'sub_issue', from: 'A', to: 'B' }],
      outstandingEdges: [{ kind: 'blocked_by', from: 'B', to: 'C' }],
      unresolvedEdges: [],
    });
  });

  it('counts an existing link as present and rejects a reversed dependency cycle', () => {
    const reversed: PlannedEdge[] = [{ kind: 'blocked_by', from: 'issue:b', to: 'issue:c' }];
    expect(() =>
      readbackPlannerEdges(handoff(reversed), reversed, {
        ...emptyInventory,
        edges: [{ kind: 'blocked_by', from: 'C', to: 'B' }],
      }),
    ).toThrow(/cycle/i);
  });

  it('rejects a conflicting parent and an observed cycle', () => {
    expect(() =>
      readbackPlannerEdges(handoff(), approved, {
        ...emptyInventory,
        edges: [{ kind: 'sub_issue', from: 'X', to: 'B' }],
      }),
    ).toThrow(/parent/i);

    const cycleEdge: PlannedEdge[] = [{ kind: 'blocked_by', from: 'issue:a', to: 'issue:b' }];
    expect(() =>
      readbackPlannerEdges(handoff(cycleEdge), cycleEdge, {
        ...emptyInventory,
        edges: [
          { kind: 'blocked_by', from: 'B', to: 'X' },
          { kind: 'blocked_by', from: 'X', to: 'A' },
        ],
      }),
    ).toThrow(/cycle/i);
  });

  it('replays successfully when all approved links are observed', () => {
    const complete: EdgeInventory = {
      ...emptyInventory,
      edges: [
        { kind: 'sub_issue', from: 'A', to: 'B' },
        { kind: 'blocked_by', from: 'B', to: 'C' },
      ],
    };
    const result = readbackPlannerEdges(handoff(), approved, complete);
    expect(result.status).toBe('ready');
    expect(result.presentEdges).toEqual(complete.edges);
    expect(result.outstandingEdges).toEqual([]);
  });

  it('reports unresolved issue endpoints without treating their edges as outstanding writes', () => {
    const plan: DiffEntry[] = [
      { key: 'issue:a', digest: 'a', action: 'no_op', id: 'A' },
      { key: 'issue:b', digest: 'b', action: 'create' },
    ];
    const partial = prepareEdgeInventoryHandoff(
      binding,
      plan,
      [
        {
          binding,
          type: 'read_back',
          key: 'issue:a',
          observation: { key: 'issue:a', id: 'A', digest: 'a' },
        },
        { binding, type: 'begin_write', key: 'issue:b', atMs: 10 },
      ],
      [{ kind: 'blocked_by', from: 'issue:a', to: 'issue:b' }],
      emptyInventory,
    );
    const result = readbackPlannerEdges(
      partial,
      [{ kind: 'blocked_by', from: 'issue:a', to: 'issue:b' }],
      emptyInventory,
    );
    expect(result.status).toBe('unresolved');
    expect(result.presentEdges).toEqual([]);
    expect(result.outstandingEdges).toEqual([]);
    expect(result.unresolvedEdges).toEqual([
      {
        edge: { kind: 'blocked_by', from: 'issue:a', to: 'issue:b' },
        missingEndpoints: ['issue:b'],
      },
    ]);
  });
});
