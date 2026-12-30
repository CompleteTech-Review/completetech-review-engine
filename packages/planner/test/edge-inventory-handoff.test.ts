import { describe, expect, it } from 'vitest';
import { prepareEdgeInventoryHandoff } from '../src/edge-inventory-handoff.js';
import type { ReceiptBinding, ReceiptEvidence } from '../src/partial-write-receipt.js';
import type { EdgeInventory, PlannedEdge } from '../src/plan-edge-ordering.js';
import type { DiffEntry } from '../src/plan-object-diff.js';

const binding: ReceiptBinding = {
  repository: 'acme/repo',
  session: 'session-1',
  version: 2,
  digest: 'draft-v2',
};

const start = (key: DiffEntry['key'], atMs = 100): ReceiptEvidence => ({
  binding,
  type: 'begin_write',
  key,
  atMs,
});

const read = (key: DiffEntry['key'], id: string, digest: string): ReceiptEvidence => ({
  binding,
  type: 'read_back',
  key,
  observation: { key, id, digest },
});

describe('edge inventory handoff', () => {
  it('prepares edges from mixed created, updated, and reused issues without mutating inputs', () => {
    const issuePlan: DiffEntry[] = [
      { key: 'issue:parent', digest: 'd-parent', action: 'create' },
      { key: 'issue:child', digest: 'd-child', action: 'no_op', id: '102' },
      { key: 'issue:blocker', digest: 'd-blocker', action: 'update', id: '103' },
    ];
    const evidence: ReceiptEvidence[] = [
      start('issue:parent', 10),
      read('issue:parent', '101', 'd-parent'),
      read('issue:child', '102', 'd-child'),
      start('issue:blocker', 20),
      read('issue:blocker', '103', 'd-blocker'),
    ];
    const approvedEdges: PlannedEdge[] = [
      { kind: 'sub_issue', from: 'issue:parent', to: 'issue:child' },
      { kind: 'blocked_by', from: 'issue:child', to: 'issue:blocker' },
    ];
    const inventory: EdgeInventory = {
      repository: 'acme/repo',
      complete: true,
      edges: [{ kind: 'blocked_by', from: '900', to: '901' }],
    };
    const snapshot = structuredClone({ binding, issuePlan, evidence, approvedEdges, inventory });

    const result = prepareEdgeInventoryHandoff(
      binding,
      issuePlan,
      evidence,
      approvedEdges,
      inventory,
    );

    expect(result.status).toBe('ready');
    expect(result.unresolvedEdges).toEqual([]);
    expect(result.identities).toEqual([
      { key: 'issue:parent', id: '101' },
      { key: 'issue:child', id: '102' },
      { key: 'issue:blocker', id: '103' },
    ]);
    expect(result.receipt.counts).toEqual({ create: 1, update: 1, no_op: 1 });
    expect(result.readyEdges).toEqual([
      { kind: 'blocked_by', from: '102', to: '103' },
      { kind: 'sub_issue', from: '101', to: '102' },
    ]);
    expect({ binding, issuePlan, evidence, approvedEdges, inventory }).toEqual(snapshot);
  });

  it('returns unresolved edges when a create is pending and schedules them after readback', () => {
    const issuePlan: DiffEntry[] = [
      { key: 'issue:a', digest: 'da', action: 'no_op', id: '10' },
      { key: 'issue:b', digest: 'db', action: 'no_op', id: '20' },
      { key: 'issue:c', digest: 'dc', action: 'create' },
    ];
    const approvedEdges: PlannedEdge[] = [
      { kind: 'sub_issue', from: 'issue:a', to: 'issue:b' },
      { kind: 'blocked_by', from: 'issue:b', to: 'issue:c' },
    ];
    const inventory: EdgeInventory = {
      repository: 'acme/repo',
      complete: true,
      edges: [],
    };
    const pendingEvidence: ReceiptEvidence[] = [
      read('issue:a', '10', 'da'),
      read('issue:b', '20', 'db'),
      start('issue:c', 30),
    ];

    const pendingResult = prepareEdgeInventoryHandoff(
      binding,
      issuePlan,
      pendingEvidence,
      approvedEdges,
      inventory,
    );

    expect(pendingResult.status).toBe('unresolved');
    expect(pendingResult.readyEdges).toEqual([{ kind: 'sub_issue', from: '10', to: '20' }]);
    expect(pendingResult.unresolvedEdges).toEqual([
      {
        edge: { kind: 'blocked_by', from: 'issue:b', to: 'issue:c' },
        missingEndpoints: ['issue:c'],
      },
    ]);
    expect(pendingResult.receipt.firstUnresolved).toEqual({
      entry: issuePlan[2],
      status: 'pending_readback',
    });

    const resolvedResult = prepareEdgeInventoryHandoff(
      binding,
      issuePlan,
      [...pendingEvidence, read('issue:c', '30', 'dc')],
      approvedEdges,
      inventory,
    );

    expect(resolvedResult.status).toBe('ready');
    expect(resolvedResult.unresolvedEdges).toEqual([]);
    expect(resolvedResult.readyEdges).toEqual([
      { kind: 'blocked_by', from: '20', to: '30' },
      { kind: 'sub_issue', from: '10', to: '20' },
    ]);
  });

  it('rejects wrong draft binding evidence and leaves mismatched create readback pending', () => {
    const issuePlan: DiffEntry[] = [{ key: 'issue:a', digest: 'da', action: 'create' }];
    const approvedEdges: PlannedEdge[] = [];
    const inventory: EdgeInventory = { repository: 'acme/repo', complete: true, edges: [] };

    const wrongDraft: ReceiptEvidence = {
      binding: { ...binding, digest: 'draft-v1' },
      type: 'begin_write',
      key: 'issue:a',
      atMs: 10,
    };
    expect(() =>
      prepareEdgeInventoryHandoff(binding, issuePlan, [wrongDraft], approvedEdges, inventory),
    ).toThrow('binding');

    const withEdge: PlannedEdge[] = [{ kind: 'blocked_by', from: 'issue:a', to: 'issue:b' }];
    const twoIssuePlan: DiffEntry[] = [
      { key: 'issue:a', digest: 'da', action: 'create' },
      { key: 'issue:b', digest: 'db', action: 'no_op', id: '2' },
    ];
    const mismatchedReadback = prepareEdgeInventoryHandoff(
      binding,
      twoIssuePlan,
      [start('issue:a', 10), read('issue:a', '1', 'wrong-digest')],
      withEdge,
      inventory,
    );
    expect(mismatchedReadback.status).toBe('unresolved');
    expect(mismatchedReadback.readyEdges).toEqual([]);
    expect(mismatchedReadback.unresolvedEdges).toEqual([
      {
        edge: { kind: 'blocked_by', from: 'issue:a', to: 'issue:b' },
        missingEndpoints: ['issue:a', 'issue:b'],
      },
    ]);
  });

  it('rejects a cycle involving an existing edge and conflicting parents', () => {
    const issuePlan: DiffEntry[] = [
      { key: 'issue:a', digest: 'da', action: 'no_op', id: '1' },
      { key: 'issue:b', digest: 'db', action: 'no_op', id: '2' },
    ];
    const evidence: ReceiptEvidence[] = [read('issue:a', '1', 'da'), read('issue:b', '2', 'db')];

    const cyclicInventory: EdgeInventory = {
      repository: 'acme/repo',
      complete: true,
      edges: [
        { kind: 'blocked_by', from: '2', to: '99' },
        { kind: 'blocked_by', from: '99', to: '1' },
      ],
    };
    expect(() =>
      prepareEdgeInventoryHandoff(
        binding,
        issuePlan,
        evidence,
        [{ kind: 'blocked_by', from: 'issue:a', to: 'issue:b' }],
        cyclicInventory,
      ),
    ).toThrow(/cycle/i);

    const parentConflictInventory: EdgeInventory = {
      repository: 'acme/repo',
      complete: true,
      edges: [{ kind: 'sub_issue', from: '99', to: '2' }],
    };
    expect(() =>
      prepareEdgeInventoryHandoff(
        binding,
        issuePlan,
        evidence,
        [{ kind: 'sub_issue', from: 'issue:a', to: 'issue:b' }],
        parentConflictInventory,
      ),
    ).toThrow(/parent/i);
  });

  it('returns no scheduled edges on replay after both planned edges appear in inventory', () => {
    const issuePlan: DiffEntry[] = [
      { key: 'issue:a', digest: 'da', action: 'create' },
      { key: 'issue:b', digest: 'db', action: 'no_op', id: '20' },
      { key: 'issue:c', digest: 'dc', action: 'create' },
    ];
    const evidence: ReceiptEvidence[] = [
      start('issue:a', 10),
      read('issue:a', '10', 'da'),
      read('issue:b', '20', 'db'),
      start('issue:c', 20),
      read('issue:c', '30', 'dc'),
    ];
    const approvedEdges: PlannedEdge[] = [
      { kind: 'sub_issue', from: 'issue:a', to: 'issue:b' },
      { kind: 'blocked_by', from: 'issue:b', to: 'issue:c' },
    ];
    const completeInventory: EdgeInventory = {
      repository: 'acme/repo',
      complete: true,
      edges: [
        { kind: 'sub_issue', from: '10', to: '20' },
        { kind: 'blocked_by', from: '20', to: '30' },
      ],
    };

    const replay = prepareEdgeInventoryHandoff(
      binding,
      issuePlan,
      evidence,
      approvedEdges,
      completeInventory,
    );
    expect(replay.status).toBe('ready');
    expect(replay.readyEdges).toEqual([]);
    expect(replay.unresolvedEdges).toEqual([]);
  });

  it('enforces repository matching, complete inventory, valid edges, and planned endpoints', () => {
    const issuePlan: DiffEntry[] = [{ key: 'issue:a', digest: 'da', action: 'create' }];
    const pendingEvidence: ReceiptEvidence[] = [start('issue:a', 10)];
    const validInventory: EdgeInventory = { repository: 'acme/repo', complete: true, edges: [] };

    expect(() =>
      prepareEdgeInventoryHandoff(binding, issuePlan, pendingEvidence, [], {
        ...validInventory,
        repository: 'other/repo',
      }),
    ).toThrow('Repository mismatch');

    expect(() =>
      prepareEdgeInventoryHandoff(binding, issuePlan, pendingEvidence, [], {
        ...validInventory,
        complete: false,
      } as never),
    ).toThrow('Inventory must be complete');

    expect(() =>
      prepareEdgeInventoryHandoff(
        binding,
        issuePlan,
        pendingEvidence,
        [{ kind: 'blocked_by', from: 'issue:a', to: 'issue:unknown' }],
        validInventory,
      ),
    ).toThrow('Missing issue endpoint');

    expect(() =>
      prepareEdgeInventoryHandoff(
        binding,
        issuePlan,
        pendingEvidence,
        [{ kind: 'blocked_by', from: 'issue:a', to: 'issue:a' }],
        validInventory,
      ),
    ).toThrow('Self-link');

    const twoIssues: DiffEntry[] = [
      { key: 'issue:a', digest: 'da', action: 'no_op', id: '1' },
      { key: 'issue:b', digest: 'db', action: 'no_op', id: '2' },
    ];
    const dupEdge: PlannedEdge = { kind: 'blocked_by', from: 'issue:a', to: 'issue:b' };
    expect(() =>
      prepareEdgeInventoryHandoff(
        binding,
        twoIssues,
        [read('issue:a', '1', 'da'), read('issue:b', '2', 'db')],
        [dupEdge, dupEdge],
        validInventory,
      ),
    ).toThrow('Duplicate proposed edge');
  });
});
