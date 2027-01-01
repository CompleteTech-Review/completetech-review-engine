import { describe, expect, it } from 'vitest';
import {
  buildFusionOwnerTransferMatrix,
  type FusionOwnerTransferMatrixResult,
} from '../src/fusion-owner-transfer-matrix.js';
import {
  comparePairedFusionInputs,
  type PairedFusionFixture,
} from '../src/paired-fusion-inputs.js';

function makeFixture(
  cases: PairedFusionFixture['run']['cases'],
  overrides: {
    corpusRevision?: string;
    caseInputs?: PairedFusionFixture['caseInputs'];
  } = {},
): PairedFusionFixture {
  return {
    corpusRevision: overrides.corpusRevision ?? 'corpus-r1',
    run: { cases },
    caseInputs:
      overrides.caseInputs ??
      cases.map((item) => ({
        caseId: item.caseId,
        inputDigest: `digest-${item.caseId}`,
      })),
  };
}

function expectNoMatrixFields(result: FusionOwnerTransferMatrixResult) {
  expect('agents' in result).toBe(false);
  expect('cells' in result).toBe(false);
  expect('byAgent' in result).toBe(false);
  expect('reconciliation' in result).toBe(false);
}

describe('fusion owner transfer matrix', () => {
  it('reports an empty reconciled matrix when paired runs match exactly', () => {
    const dedicated = makeFixture([
      {
        caseId: 'c1',
        agents: ['alpha', 'beta'],
        completed: true,
        findings: [
          { findingId: 'f1', agentId: 'alpha' },
          { findingId: 'f2', agentId: 'beta' },
        ],
      },
    ]);
    const fused = makeFixture([
      {
        caseId: 'c1',
        agents: ['alpha', 'beta'],
        completed: true,
        findings: [
          { findingId: 'f1', agentId: 'alpha' },
          { findingId: 'f2', agentId: 'beta' },
        ],
      },
    ]);

    const comparison = comparePairedFusionInputs(dedicated, fused, 0);
    const matrix = buildFusionOwnerTransferMatrix(comparison);

    expect(matrix).toEqual({
      status: 'complete',
      passed: true,
      withinTolerance: true,
      ownershipMatches: true,
      lost: [],
      extra: [],
      reassigned: [],
      agents: [],
      cells: [],
      byAgent: [],
      reconciliation: {
        reassignedCount: 0,
        outgoingTotal: 0,
        incomingTotal: 0,
        cellCountTotal: 0,
        matchesReassigned: true,
      },
    });
  });

  it('captures reciprocal swaps with unchanged per-agent totals and fails ownership', () => {
    const dedicated = makeFixture([
      {
        caseId: 'swap-case',
        agents: ['alpha', 'beta'],
        completed: true,
        findings: [
          { findingId: 'f-alpha', agentId: 'alpha' },
          { findingId: 'f-beta', agentId: 'beta' },
        ],
      },
    ]);
    const fused = makeFixture([
      {
        caseId: 'swap-case',
        agents: ['alpha', 'beta'],
        completed: true,
        findings: [
          { findingId: 'f-alpha', agentId: 'beta' },
          { findingId: 'f-beta', agentId: 'alpha' },
        ],
      },
    ]);

    const comparison = comparePairedFusionInputs(dedicated, fused, 10);
    const matrix = buildFusionOwnerTransferMatrix(comparison);

    expect(matrix).toEqual({
      status: 'complete',
      passed: false,
      withinTolerance: true,
      ownershipMatches: false,
      lost: [],
      extra: [],
      reassigned: [
        {
          caseId: 'swap-case',
          findingId: 'f-alpha',
          dedicatedAgentId: 'alpha',
          fusedAgentId: 'beta',
        },
        {
          caseId: 'swap-case',
          findingId: 'f-beta',
          dedicatedAgentId: 'beta',
          fusedAgentId: 'alpha',
        },
      ],
      agents: ['alpha', 'beta'],
      cells: [
        {
          dedicatedAgentId: 'alpha',
          fusedAgentId: 'beta',
          count: 1,
          witnesses: [{ caseId: 'swap-case', findingId: 'f-alpha' }],
        },
        {
          dedicatedAgentId: 'beta',
          fusedAgentId: 'alpha',
          count: 1,
          witnesses: [{ caseId: 'swap-case', findingId: 'f-beta' }],
        },
      ],
      byAgent: [
        { agentId: 'alpha', outgoing: 1, incoming: 1, net: 0 },
        { agentId: 'beta', outgoing: 1, incoming: 1, net: 0 },
      ],
      reconciliation: {
        reassignedCount: 2,
        outgoingTotal: 2,
        incomingTotal: 2,
        cellCountTotal: 2,
        matchesReassigned: true,
      },
    });
  });

  it('captures a three-agent rotation where every agent has net zero transfer', () => {
    const dedicated = makeFixture([
      {
        caseId: 'rot-1',
        agents: ['alpha', 'beta', 'gamma'],
        completed: true,
        findings: [
          { findingId: 'f1', agentId: 'alpha' },
          { findingId: 'f2', agentId: 'beta' },
          { findingId: 'f3', agentId: 'gamma' },
        ],
      },
    ]);
    const fused = makeFixture([
      {
        caseId: 'rot-1',
        agents: ['alpha', 'beta', 'gamma'],
        completed: true,
        findings: [
          { findingId: 'f1', agentId: 'beta' },
          { findingId: 'f2', agentId: 'gamma' },
          { findingId: 'f3', agentId: 'alpha' },
        ],
      },
    ]);

    const matrix = buildFusionOwnerTransferMatrix(comparePairedFusionInputs(dedicated, fused, 5));

    expect(matrix).toMatchObject({
      status: 'complete',
      passed: false,
      withinTolerance: true,
      ownershipMatches: false,
      agents: ['alpha', 'beta', 'gamma'],
      cells: [
        {
          dedicatedAgentId: 'alpha',
          fusedAgentId: 'beta',
          count: 1,
          witnesses: [{ caseId: 'rot-1', findingId: 'f1' }],
        },
        {
          dedicatedAgentId: 'beta',
          fusedAgentId: 'gamma',
          count: 1,
          witnesses: [{ caseId: 'rot-1', findingId: 'f2' }],
        },
        {
          dedicatedAgentId: 'gamma',
          fusedAgentId: 'alpha',
          count: 1,
          witnesses: [{ caseId: 'rot-1', findingId: 'f3' }],
        },
      ],
      byAgent: [
        { agentId: 'alpha', outgoing: 1, incoming: 1, net: 0 },
        { agentId: 'beta', outgoing: 1, incoming: 1, net: 0 },
        { agentId: 'gamma', outgoing: 1, incoming: 1, net: 0 },
      ],
      reconciliation: {
        reassignedCount: 3,
        outgoingTotal: 3,
        incomingTotal: 3,
        cellCountTotal: 3,
        matchesReassigned: true,
      },
    });
  });

  it('keeps repeated finding IDs across cases as distinct case-qualified witnesses', () => {
    const dedicated = makeFixture([
      {
        caseId: 'case-b',
        agents: ['alpha', 'beta'],
        completed: true,
        findings: [{ findingId: 'shared-id', agentId: 'alpha' }],
      },
      {
        caseId: 'case-a',
        agents: ['alpha', 'beta'],
        completed: true,
        findings: [{ findingId: 'shared-id', agentId: 'alpha' }],
      },
    ]);
    const fused = makeFixture([
      {
        caseId: 'case-a',
        agents: ['alpha', 'beta'],
        completed: true,
        findings: [{ findingId: 'shared-id', agentId: 'beta' }],
      },
      {
        caseId: 'case-b',
        agents: ['alpha', 'beta'],
        completed: true,
        findings: [{ findingId: 'shared-id', agentId: 'beta' }],
      },
    ]);

    const matrix = buildFusionOwnerTransferMatrix(comparePairedFusionInputs(dedicated, fused, 0));

    expect(matrix).toMatchObject({
      status: 'complete',
      passed: false,
      withinTolerance: true,
      ownershipMatches: false,
      cells: [
        {
          dedicatedAgentId: 'alpha',
          fusedAgentId: 'beta',
          count: 2,
          witnesses: [
            { caseId: 'case-a', findingId: 'shared-id' },
            { caseId: 'case-b', findingId: 'shared-id' },
          ],
        },
      ],
      byAgent: [
        { agentId: 'alpha', outgoing: 2, incoming: 0, net: -2 },
        { agentId: 'beta', outgoing: 0, incoming: 2, net: 2 },
      ],
      reconciliation: {
        reassignedCount: 2,
        outgoingTotal: 2,
        incomingTotal: 2,
        cellCountTotal: 2,
        matchesReassigned: true,
      },
    });
  });

  it('keeps losses and extras separate and preserves scorer tolerance and pass decisions', () => {
    const dedicated = makeFixture([
      {
        caseId: 'mixed',
        agents: ['alpha', 'beta'],
        completed: true,
        findings: [
          { findingId: 'f-lost', agentId: 'alpha' },
          { findingId: 'f-moved', agentId: 'alpha' },
        ],
      },
    ]);
    const fused = makeFixture([
      {
        caseId: 'mixed',
        agents: ['alpha', 'beta'],
        completed: true,
        findings: [
          { findingId: 'f-extra', agentId: 'beta' },
          { findingId: 'f-moved', agentId: 'beta' },
        ],
      },
    ]);

    const belowTolerance = buildFusionOwnerTransferMatrix(
      comparePairedFusionInputs(dedicated, fused, 1),
    );
    const atTolerance = buildFusionOwnerTransferMatrix(
      comparePairedFusionInputs(dedicated, fused, 2),
    );

    expect(belowTolerance).toMatchObject({
      status: 'complete',
      passed: false,
      withinTolerance: false,
      ownershipMatches: false,
      lost: [{ caseId: 'mixed', findingId: 'f-lost', agentId: 'alpha' }],
      extra: [{ caseId: 'mixed', findingId: 'f-extra', agentId: 'beta' }],
      cells: [
        {
          dedicatedAgentId: 'alpha',
          fusedAgentId: 'beta',
          count: 1,
          witnesses: [{ caseId: 'mixed', findingId: 'f-moved' }],
        },
      ],
      byAgent: [
        { agentId: 'alpha', outgoing: 1, incoming: 0, net: -1 },
        { agentId: 'beta', outgoing: 0, incoming: 1, net: 1 },
      ],
      reconciliation: {
        reassignedCount: 1,
        outgoingTotal: 1,
        incomingTotal: 1,
        cellCountTotal: 1,
        matchesReassigned: true,
      },
    });

    expect(atTolerance).toMatchObject({
      status: 'complete',
      passed: false,
      withinTolerance: true,
      ownershipMatches: false,
      reconciliation: {
        reassignedCount: 1,
        outgoingTotal: 1,
        incomingTotal: 1,
        cellCountTotal: 1,
        matchesReassigned: true,
      },
    });
  });

  it('propagates unavailable comparisons on digest mismatch or missing evidence without a zero matrix', () => {
    const dedicated = makeFixture([
      { caseId: 'c1', agents: ['alpha'], completed: true, findings: [] },
    ]);
    const mismatchedDigest = makeFixture(
      [{ caseId: 'c1', agents: ['alpha'], completed: true, findings: [] }],
      { caseInputs: [{ caseId: 'c1', inputDigest: 'other-digest' }] },
    );

    const mismatchResult = buildFusionOwnerTransferMatrix(
      comparePairedFusionInputs(dedicated, mismatchedDigest, 0),
    );
    expect(mismatchResult).toEqual({ status: 'unavailable', reason: 'input-mismatch' });
    expectNoMatrixFields(mismatchResult);

    const missingResult = buildFusionOwnerTransferMatrix(
      comparePairedFusionInputs(dedicated, undefined, 0),
    );
    expect(missingResult).toEqual({ status: 'unavailable', reason: 'missing-input-evidence' });
    expectNoMatrixFields(missingResult);
  });

  it('propagates incomplete comparisons without a zero-error matrix', () => {
    const dedicated = makeFixture([
      {
        caseId: 'c1',
        agents: ['alpha', 'beta'],
        completed: true,
        findings: [{ findingId: 'f1', agentId: 'alpha' }],
      },
    ]);
    const unfinished = makeFixture([
      {
        caseId: 'c1',
        agents: ['alpha', 'beta'],
        completed: false,
        findings: [],
      },
    ]);

    const result = buildFusionOwnerTransferMatrix(
      comparePairedFusionInputs(dedicated, unfinished, 10),
    );
    expect(result).toEqual({
      status: 'incomplete',
      passed: false,
      withinTolerance: null,
      ownershipMatches: null,
      lost: null,
      extra: null,
      reassigned: null,
    });
    expectNoMatrixFields(result);
  });

  it('produces identical output under input and reassignment permutations', () => {
    const dedicatedA = makeFixture([
      {
        caseId: 'c1',
        agents: ['alpha', 'beta', 'gamma'],
        completed: true,
        findings: [
          { findingId: 'f1', agentId: 'alpha' },
          { findingId: 'f2', agentId: 'beta' },
        ],
      },
      {
        caseId: 'c2',
        agents: ['alpha', 'beta', 'gamma'],
        completed: true,
        findings: [{ findingId: 'f1', agentId: 'gamma' }],
      },
    ]);
    const fusedA = makeFixture([
      {
        caseId: 'c1',
        agents: ['alpha', 'beta', 'gamma'],
        completed: true,
        findings: [
          { findingId: 'f1', agentId: 'beta' },
          { findingId: 'f2', agentId: 'gamma' },
        ],
      },
      {
        caseId: 'c2',
        agents: ['alpha', 'beta', 'gamma'],
        completed: true,
        findings: [{ findingId: 'f1', agentId: 'alpha' }],
      },
    ]);

    const dedicatedB = makeFixture(
      [...dedicatedA.run.cases].reverse().map((item) => ({
        ...item,
        agents: [...item.agents].reverse(),
        findings: [...item.findings].reverse(),
      })),
      { caseInputs: [...dedicatedA.caseInputs].reverse() },
    );
    const fusedB = makeFixture(
      [...fusedA.run.cases].reverse().map((item) => ({
        ...item,
        agents: [...item.agents].reverse(),
        findings: [...item.findings].reverse(),
      })),
      { caseInputs: [...fusedA.caseInputs].reverse() },
    );

    const comparisonA = comparePairedFusionInputs(dedicatedA, fusedA, 0);
    const comparisonB = comparePairedFusionInputs(dedicatedB, fusedB, 0);

    expect(buildFusionOwnerTransferMatrix(comparisonA)).toEqual(
      buildFusionOwnerTransferMatrix(comparisonB),
    );

    if (comparisonA.status !== 'complete') throw new Error('expected complete comparison');
    const reversedReassigned = {
      ...comparisonA,
      reassigned: [...comparisonA.reassigned].reverse(),
    };
    expect(buildFusionOwnerTransferMatrix(reversedReassigned)).toMatchObject({
      agents: ['alpha', 'beta', 'gamma'],
      cells: (
        buildFusionOwnerTransferMatrix(comparisonA) as Extract<
          FusionOwnerTransferMatrixResult,
          { status: 'complete' }
        >
      ).cells,
    });
  });

  it('rejects malformed complete comparisons with self-transfers or duplicate witnesses', () => {
    const base = {
      status: 'complete' as const,
      passed: false,
      withinTolerance: true,
      ownershipMatches: false,
      lost: [],
      extra: [],
    };

    expect(() =>
      buildFusionOwnerTransferMatrix({
        ...base,
        reassigned: [
          { caseId: 'c1', findingId: 'f1', dedicatedAgentId: 'alpha', fusedAgentId: 'alpha' },
        ],
      }),
    ).toThrow();

    expect(() =>
      buildFusionOwnerTransferMatrix({
        ...base,
        reassigned: [
          { caseId: 'c1', findingId: 'f1', dedicatedAgentId: 'alpha', fusedAgentId: 'beta' },
          { caseId: 'c1', findingId: 'f1', dedicatedAgentId: 'alpha', fusedAgentId: 'beta' },
        ],
      }),
    ).toThrow();
  });
});
