import { describe, expect, it } from 'vitest';
import { prepareEdgeInventoryHandoff } from '../src/edge-inventory-handoff.js';
import type { ReceiptBinding, ReceiptEvidence } from '../src/partial-write-receipt.js';
import type { EdgeInventory, PlannedEdge } from '../src/plan-edge-ordering.js';
import type { DiffEntry } from '../src/plan-object-diff.js';
import { readbackPlannerEdges } from '../src/planner-edge-readback.js';

const binding: ReceiptBinding = {
  repository: 'acme/repo',
  session: 'session-cycle-preflight',
  version: 1,
  digest: 'draft-v1',
};

const start = (key: DiffEntry['key'], atMs = 10): ReceiptEvidence => ({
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

describe('pending edge cycle preflight', () => {
  it('rejects a blocked_by cycle through pending and remaining creates before returning readyEdges', () => {
    const issuePlan: DiffEntry[] = [
      { key: 'issue:x', digest: 'dx', action: 'no_op', id: '1' },
      { key: 'issue:y', digest: 'dy', action: 'no_op', id: '2' },
      { key: 'issue:a', digest: 'da', action: 'no_op', id: '10' },
      { key: 'issue:b', digest: 'db', action: 'create' },
      { key: 'issue:c', digest: 'dc', action: 'create' },
    ];
    const evidence: ReceiptEvidence[] = [
      read('issue:x', '1', 'dx'),
      read('issue:y', '2', 'dy'),
      read('issue:a', '10', 'da'),
      start('issue:b', 20),
    ];
    const approvedEdges: PlannedEdge[] = [
      { kind: 'blocked_by', from: 'issue:x', to: 'issue:y' },
      { kind: 'blocked_by', from: 'issue:a', to: 'issue:b' },
      { kind: 'blocked_by', from: 'issue:b', to: 'issue:c' },
      { kind: 'blocked_by', from: 'issue:c', to: 'issue:a' },
    ];
    const inventory: EdgeInventory = { repository: 'acme/repo', complete: true, edges: [] };
    const snapshot = structuredClone({ binding, issuePlan, evidence, approvedEdges, inventory });

    expect(() =>
      prepareEdgeInventoryHandoff(binding, issuePlan, evidence, approvedEdges, inventory),
    ).toThrow(/cycle/i);
    expect({ binding, issuePlan, evidence, approvedEdges, inventory }).toEqual(snapshot);
  });

  it('rejects a sub_issue cycle contained within pending and remaining creates', () => {
    const issuePlan: DiffEntry[] = [
      { key: 'issue:x', digest: 'dx', action: 'no_op', id: '1' },
      { key: 'issue:y', digest: 'dy', action: 'no_op', id: '2' },
      { key: 'issue:p', digest: 'dp', action: 'create' },
      { key: 'issue:q', digest: 'dq', action: 'create' },
    ];
    const evidence: ReceiptEvidence[] = [
      read('issue:x', '1', 'dx'),
      read('issue:y', '2', 'dy'),
      start('issue:p', 20),
    ];
    const approvedEdges: PlannedEdge[] = [
      { kind: 'sub_issue', from: 'issue:x', to: 'issue:y' },
      { kind: 'sub_issue', from: 'issue:p', to: 'issue:q' },
      { kind: 'sub_issue', from: 'issue:q', to: 'issue:p' },
    ];
    const inventory: EdgeInventory = { repository: 'acme/repo', complete: true, edges: [] };

    expect(() =>
      prepareEdgeInventoryHandoff(binding, issuePlan, evidence, approvedEdges, inventory),
    ).toThrow(/cycle/i);
  });

  it('rejects a cycle completed by an observed edge across an unresolved issue key', () => {
    const issuePlan: DiffEntry[] = [
      { key: 'issue:a', digest: 'da', action: 'no_op', id: '10' },
      { key: 'issue:b', digest: 'db', action: 'no_op', id: '20' },
      { key: 'issue:c', digest: 'dc', action: 'no_op', id: '30' },
      { key: 'issue:pending', digest: 'dp', action: 'create' },
    ];
    const evidence: ReceiptEvidence[] = [
      read('issue:a', '10', 'da'),
      read('issue:b', '20', 'db'),
      read('issue:c', '30', 'dc'),
      start('issue:pending', 40),
    ];
    const approvedEdges: PlannedEdge[] = [
      { kind: 'blocked_by', from: 'issue:a', to: 'issue:c' },
      { kind: 'blocked_by', from: 'issue:a', to: 'issue:pending' },
      { kind: 'blocked_by', from: 'issue:pending', to: 'issue:b' },
    ];
    const inventory: EdgeInventory = {
      repository: 'acme/repo',
      complete: true,
      edges: [{ kind: 'blocked_by', from: '20', to: '10' }],
    };

    expect(() =>
      prepareEdgeInventoryHandoff(binding, issuePlan, evidence, approvedEdges, inventory),
    ).toThrow(/cycle/i);
  });

  it('keeps unresolved issue keys distinct from identical observed IDs', () => {
    const issuePlan: DiffEntry[] = [
      { key: 'issue:a', digest: 'da', action: 'no_op', id: '10' },
      { key: 'issue:b', digest: 'db', action: 'no_op', id: '20' },
      { key: 'issue:pending', digest: 'dp', action: 'create' },
    ];
    const evidence: ReceiptEvidence[] = [
      read('issue:a', '10', 'da'),
      read('issue:b', '20', 'db'),
      start('issue:pending', 30),
    ];
    const approvedEdges: PlannedEdge[] = [
      { kind: 'sub_issue', from: 'issue:a', to: 'issue:pending' },
      { kind: 'blocked_by', from: 'issue:pending', to: 'issue:a' },
      { kind: 'blocked_by', from: 'issue:a', to: 'issue:b' },
    ];
    // Observed ID literally equals the unresolved key string 'issue:pending'.
    const inventory: EdgeInventory = {
      repository: 'acme/repo',
      complete: true,
      edges: [
        { kind: 'sub_issue', from: '99', to: 'issue:pending' },
        { kind: 'blocked_by', from: '10', to: 'issue:pending' },
      ],
    };

    const result = prepareEdgeInventoryHandoff(
      binding,
      issuePlan,
      evidence,
      approvedEdges,
      inventory,
    );

    expect(result.status).toBe('unresolved');
    expect(result.identities).toEqual([
      { key: 'issue:a', id: '10' },
      { key: 'issue:b', id: '20' },
    ]);
    expect(result.readyEdges).toEqual([{ kind: 'blocked_by', from: '10', to: '20' }]);
    expect(result.unresolvedEdges).toEqual([
      {
        edge: { kind: 'sub_issue', from: 'issue:a', to: 'issue:pending' },
        missingEndpoints: ['issue:pending'],
      },
      {
        edge: { kind: 'blocked_by', from: 'issue:pending', to: 'issue:a' },
        missingEndpoints: ['issue:pending'],
      },
    ]);
  });

  it('rejects conflicting parents for an unresolved child even with another resolvable edge', () => {
    const issuePlan: DiffEntry[] = [
      { key: 'issue:p1', digest: 'd1', action: 'no_op', id: '10' },
      { key: 'issue:p2', digest: 'd2', action: 'no_op', id: '20' },
      { key: 'issue:child', digest: 'dc', action: 'create' },
      { key: 'issue:other', digest: 'do', action: 'create' },
    ];
    const evidence: ReceiptEvidence[] = [
      read('issue:p1', '10', 'd1'),
      read('issue:p2', '20', 'd2'),
      start('issue:child', 30),
    ];
    const inventory: EdgeInventory = { repository: 'acme/repo', complete: true, edges: [] };

    expect(() =>
      prepareEdgeInventoryHandoff(
        binding,
        issuePlan,
        evidence,
        [
          { kind: 'blocked_by', from: 'issue:p1', to: 'issue:p2' },
          { kind: 'sub_issue', from: 'issue:p1', to: 'issue:child' },
          { kind: 'sub_issue', from: 'issue:p2', to: 'issue:child' },
        ],
        inventory,
      ),
    ).toThrow(/parent/i);

    expect(() =>
      prepareEdgeInventoryHandoff(
        binding,
        issuePlan,
        evidence,
        [
          { kind: 'sub_issue', from: 'issue:child', to: 'issue:other' },
          { kind: 'sub_issue', from: 'issue:p1', to: 'issue:other' },
        ],
        inventory,
      ),
    ).toThrow(/parent/i);
  });

  it('resumes a valid partial plan to completion and verifies readback', () => {
    const issuePlan: DiffEntry[] = [
      { key: 'issue:a', digest: 'da', action: 'no_op', id: '10' },
      { key: 'issue:b', digest: 'db', action: 'no_op', id: '20' },
      { key: 'issue:c', digest: 'dc', action: 'create' },
      { key: 'issue:d', digest: 'dd', action: 'create' },
    ];
    const approvedEdges: PlannedEdge[] = [
      { kind: 'sub_issue', from: 'issue:a', to: 'issue:b' },
      { kind: 'blocked_by', from: 'issue:b', to: 'issue:c' },
      { kind: 'sub_issue', from: 'issue:b', to: 'issue:c' },
      { kind: 'blocked_by', from: 'issue:c', to: 'issue:d' },
    ];
    const initialInventory: EdgeInventory = { repository: 'acme/repo', complete: true, edges: [] };
    const step1Evidence: ReceiptEvidence[] = [
      read('issue:a', '10', 'da'),
      read('issue:b', '20', 'db'),
      start('issue:c', 30),
    ];

    const step1 = prepareEdgeInventoryHandoff(
      binding,
      issuePlan,
      step1Evidence,
      approvedEdges,
      initialInventory,
    );
    expect(step1.status).toBe('unresolved');
    expect(step1.identities).toEqual([
      { key: 'issue:a', id: '10' },
      { key: 'issue:b', id: '20' },
    ]);
    expect(step1.readyEdges).toEqual([{ kind: 'sub_issue', from: '10', to: '20' }]);
    expect(step1.unresolvedEdges).toEqual([
      {
        edge: { kind: 'blocked_by', from: 'issue:b', to: 'issue:c' },
        missingEndpoints: ['issue:c'],
      },
      {
        edge: { kind: 'sub_issue', from: 'issue:b', to: 'issue:c' },
        missingEndpoints: ['issue:c'],
      },
      {
        edge: { kind: 'blocked_by', from: 'issue:c', to: 'issue:d' },
        missingEndpoints: ['issue:c', 'issue:d'],
      },
    ]);

    const step1Readback = readbackPlannerEdges(step1, approvedEdges, initialInventory);
    expect(step1Readback.status).toBe('unresolved');
    expect(step1Readback.presentEdges).toEqual([]);
    expect(step1Readback.outstandingEdges).toEqual([{ kind: 'sub_issue', from: '10', to: '20' }]);
    expect(step1Readback.unresolvedEdges).toEqual(step1.unresolvedEdges);

    // Resume after issue:c is read back while issue:d is still remaining.
    const step2Evidence: ReceiptEvidence[] = [...step1Evidence, read('issue:c', '30', 'dc')];
    const step2Inventory: EdgeInventory = {
      repository: 'acme/repo',
      complete: true,
      edges: [{ kind: 'sub_issue', from: '10', to: '20' }],
    };
    const step2 = prepareEdgeInventoryHandoff(
      binding,
      issuePlan,
      step2Evidence,
      approvedEdges,
      step2Inventory,
    );
    expect(step2.status).toBe('unresolved');
    expect(step2.readyEdges).toEqual([
      { kind: 'blocked_by', from: '20', to: '30' },
      { kind: 'sub_issue', from: '20', to: '30' },
    ]);
    expect(step2.unresolvedEdges).toEqual([
      {
        edge: { kind: 'blocked_by', from: 'issue:c', to: 'issue:d' },
        missingEndpoints: ['issue:d'],
      },
    ]);

    // Resume after issue:d is created and read back.
    const step3Evidence: ReceiptEvidence[] = [
      ...step2Evidence,
      start('issue:d', 40),
      read('issue:d', '40', 'dd'),
    ];
    const step3Inventory: EdgeInventory = {
      repository: 'acme/repo',
      complete: true,
      edges: [
        { kind: 'sub_issue', from: '10', to: '20' },
        { kind: 'blocked_by', from: '20', to: '30' },
        { kind: 'sub_issue', from: '20', to: '30' },
      ],
    };
    const step3 = prepareEdgeInventoryHandoff(
      binding,
      issuePlan,
      step3Evidence,
      approvedEdges,
      step3Inventory,
    );
    expect(step3.status).toBe('ready');
    expect(step3.readyEdges).toEqual([{ kind: 'blocked_by', from: '30', to: '40' }]);
    expect(step3.unresolvedEdges).toEqual([]);

    // Final readback after all planned edges appear in inventory.
    const finalInventory: EdgeInventory = {
      repository: 'acme/repo',
      complete: true,
      edges: [
        { kind: 'sub_issue', from: '10', to: '20' },
        { kind: 'blocked_by', from: '20', to: '30' },
        { kind: 'sub_issue', from: '20', to: '30' },
        { kind: 'blocked_by', from: '30', to: '40' },
      ],
    };
    const finalReadback = readbackPlannerEdges(step3, approvedEdges, finalInventory);
    expect(finalReadback.status).toBe('ready');
    expect(finalReadback.outstandingEdges).toEqual([]);
    expect(finalReadback.unresolvedEdges).toEqual([]);
    expect(finalReadback.presentEdges).toEqual([
      { kind: 'sub_issue', from: '10', to: '20' },
      { kind: 'blocked_by', from: '20', to: '30' },
      { kind: 'sub_issue', from: '20', to: '30' },
      { kind: 'blocked_by', from: '30', to: '40' },
    ]);

    const replay = prepareEdgeInventoryHandoff(
      binding,
      issuePlan,
      step3Evidence,
      approvedEdges,
      finalInventory,
    );
    expect(replay.status).toBe('ready');
    expect(replay.readyEdges).toEqual([]);
    expect(replay.unresolvedEdges).toEqual([]);
  });
});
