import { describe, expect, it } from 'vitest';
import {
  compareShardedFusionRuns,
  type FusionShardInventory,
} from '../src/fusion-sharded-comparison.js';
import type { FusionRun } from '../src/fusion-quality-comparison.js';
import {
  comparePairedFusionInputs,
  type PairedFusionFixture,
} from '../src/paired-fusion-inputs.js';

type RunCase = FusionRun['cases'][number];

const makeCase = (
  caseId: string,
  findings: { findingId: string; agentId: string }[],
  agents: string[] = ['alpha', 'beta'],
  completed = true,
): RunCase => ({
  caseId,
  agents,
  completed,
  findings,
});

const baseCases = (): RunCase[] => [
  makeCase('case-1', [
    { findingId: 'f1', agentId: 'alpha' },
    { findingId: 'f2', agentId: 'beta' },
  ]),
  makeCase('case-2', [{ findingId: 'f3', agentId: 'alpha' }]),
  makeCase('case-3', [{ findingId: 'f4', agentId: 'beta' }]),
  makeCase('case-4', [], ['alpha']),
];

const baseDigests = new Map<string, string>([
  ['case-1', 'digest-1'],
  ['case-2', 'digest-2'],
  ['case-3', 'digest-3'],
  ['case-4', 'digest-4'],
]);

const expectedCaseIds = ['case-1', 'case-2', 'case-3', 'case-4'];

const fixtureFor = (cases: RunCase[], corpusRevision = 'corpus-r1'): PairedFusionFixture => ({
  corpusRevision,
  run: { cases },
  caseInputs: cases.map((item) => ({
    caseId: item.caseId,
    inputDigest: baseDigests.get(item.caseId) ?? `digest-${item.caseId}`,
  })),
});

const inventoryFor = (
  groups: { shardId: string; cases: RunCase[]; corpusRevision?: string }[],
  expectedShardIds = groups.map((group) => group.shardId),
): FusionShardInventory => ({
  expectedShardIds,
  shards: groups.map((group) => ({
    shardId: group.shardId,
    fixture: fixtureFor(group.cases, group.corpusRevision),
  })),
});

describe('sharded paired fusion comparison', () => {
  it('matches an unpartitioned run across opposite partitions and reordered records', () => {
    const dedicatedCases = baseCases();
    const fusedCases = baseCases();
    fusedCases[0]!.findings.reverse();
    fusedCases[0]!.agents.reverse();

    const dedicated = inventoryFor([
      { shardId: 'd-1', cases: [dedicatedCases[0]!, dedicatedCases[1]!] },
      { shardId: 'd-2', cases: [dedicatedCases[2]!, dedicatedCases[3]!] },
    ]);
    const fused = inventoryFor(
      [
        { shardId: 'f-2', cases: [fusedCases[3]!, fusedCases[0]!] },
        { shardId: 'f-1', cases: [fusedCases[2]!, fusedCases[1]!] },
      ],
      ['f-1', 'f-2'],
    );
    fused.shards[0]!.fixture.caseInputs.reverse();

    const unpartitioned = comparePairedFusionInputs(
      fixtureFor(dedicatedCases),
      fixtureFor(fusedCases),
      0,
    );
    const sharded = compareShardedFusionRuns(expectedCaseIds, dedicated, fused, 0);

    expect(sharded).toEqual(unpartitioned);
    expect(sharded).toMatchObject({
      status: 'complete',
      passed: true,
      withinTolerance: true,
      ownershipMatches: true,
      lost: [],
      extra: [],
      reassigned: [],
    });
  });

  it('applies tolerance once across the whole corpus rather than per shard', () => {
    const dedicatedCases = baseCases();
    const fusedCases = baseCases();
    // Lose one finding in shard-a (case-1) and one in shard-b (case-3).
    fusedCases[0]!.findings = [{ findingId: 'f2', agentId: 'beta' }];
    fusedCases[2]!.findings = [];

    const dedicated = inventoryFor([
      { shardId: 'd-a', cases: [dedicatedCases[0]!, dedicatedCases[1]!] },
      { shardId: 'd-b', cases: [dedicatedCases[2]!, dedicatedCases[3]!] },
    ]);
    const fused = inventoryFor([
      { shardId: 'f-a', cases: [fusedCases[0]!, fusedCases[3]!] },
      { shardId: 'f-b', cases: [fusedCases[1]!, fusedCases[2]!] },
    ]);

    const expectedFail = comparePairedFusionInputs(
      fixtureFor(dedicatedCases),
      fixtureFor(fusedCases),
      1,
    );
    const shardedFail = compareShardedFusionRuns(expectedCaseIds, dedicated, fused, 1);

    expect(shardedFail).toEqual(expectedFail);
    expect(shardedFail).toMatchObject({
      status: 'complete',
      passed: false,
      withinTolerance: false,
      ownershipMatches: true,
      lost: [
        { caseId: 'case-1', findingId: 'f1', agentId: 'alpha' },
        { caseId: 'case-3', findingId: 'f4', agentId: 'beta' },
      ],
      extra: [],
      reassigned: [],
    });

    const shardedPass = compareShardedFusionRuns(expectedCaseIds, dedicated, fused, 2);
    expect(shardedPass).toEqual(
      comparePairedFusionInputs(fixtureFor(dedicatedCases), fixtureFor(fusedCases), 2),
    );
    expect(shardedPass).toMatchObject({
      status: 'complete',
      passed: true,
      withinTolerance: true,
      ownershipMatches: true,
    });
  });

  it('fails ownership on reassignment with zero losses even under high tolerance', () => {
    const dedicatedCases = baseCases();
    const fusedCases = baseCases();
    fusedCases[0]!.findings[0]!.agentId = 'beta';

    const dedicated = inventoryFor([
      { shardId: 'd-1', cases: [dedicatedCases[0]!, dedicatedCases[2]!] },
      { shardId: 'd-2', cases: [dedicatedCases[1]!, dedicatedCases[3]!] },
    ]);
    const fused = inventoryFor([
      { shardId: 'f-1', cases: [fusedCases[3]!, fusedCases[2]!] },
      { shardId: 'f-2', cases: [fusedCases[1]!, fusedCases[0]!] },
    ]);

    const sharded = compareShardedFusionRuns(expectedCaseIds, dedicated, fused, 10);
    expect(sharded).toEqual(
      comparePairedFusionInputs(fixtureFor(dedicatedCases), fixtureFor(fusedCases), 10),
    );
    expect(sharded).toMatchObject({
      status: 'complete',
      passed: false,
      withinTolerance: true,
      ownershipMatches: false,
      lost: [],
      extra: [],
      reassigned: [
        {
          caseId: 'case-1',
          findingId: 'f1',
          dedicatedAgentId: 'alpha',
          fusedAgentId: 'beta',
        },
      ],
    });
  });

  it('rejects a missing shard on both sides', () => {
    const cases = baseCases();
    const dedicatedMissingDeclared = inventoryFor(
      [{ shardId: 's-1', cases: [cases[0]!, cases[1]!] }],
      ['s-1', 's-2'],
    );
    const fusedMissingDeclared = inventoryFor(
      [{ shardId: 's-1', cases: [cases[0]!, cases[1]!] }],
      ['s-1', 's-2'],
    );

    expect(() =>
      compareShardedFusionRuns(expectedCaseIds, dedicatedMissingDeclared, fusedMissingDeclared, 10),
    ).toThrow(/incomplete shard set/i);

    const dedicatedOmittedBoth = inventoryFor([{ shardId: 's-1', cases: [cases[0]!, cases[1]!] }]);
    const fusedOmittedBoth = inventoryFor([{ shardId: 's-1', cases: [cases[0]!, cases[1]!] }]);

    expect(() =>
      compareShardedFusionRuns(expectedCaseIds, dedicatedOmittedBoth, fusedOmittedBoth, 10),
    ).toThrow(/missing expected case/i);
  });

  it('rejects incomplete shard sets, duplicate shards, and unexpected shards', () => {
    const cases = baseCases();
    const valid = inventoryFor([
      { shardId: 's-1', cases: [cases[0]!, cases[1]!] },
      { shardId: 's-2', cases: [cases[2]!, cases[3]!] },
    ]);
    const duplicateShard = inventoryFor(
      [
        { shardId: 's-1', cases: [cases[0]!, cases[1]!] },
        { shardId: 's-1', cases: [cases[2]!, cases[3]!] },
      ],
      ['s-1', 's-2'],
    );
    const unexpectedShard = inventoryFor(
      [
        { shardId: 's-1', cases: [cases[0]!, cases[1]!] },
        { shardId: 's-extra', cases: [cases[2]!, cases[3]!] },
      ],
      ['s-1', 's-2'],
    );
    const emptyExpectedShards: FusionShardInventory = {
      expectedShardIds: [],
      shards: [],
    };

    for (const bad of [duplicateShard, unexpectedShard, emptyExpectedShards]) {
      expect(() => compareShardedFusionRuns(expectedCaseIds, valid, bad, 0)).toThrow();
    }
    expect(() => compareShardedFusionRuns(expectedCaseIds, valid, undefined, 0)).toThrow();
  });

  it('rejects missing, extra, and overlapping cases against the expected roster', () => {
    const cases = baseCases();
    const valid = inventoryFor([
      { shardId: 's-1', cases: [cases[0]!, cases[1]!] },
      { shardId: 's-2', cases: [cases[2]!, cases[3]!] },
    ]);
    const overlapping = inventoryFor([
      { shardId: 's-1', cases: [cases[0]!, cases[1]!] },
      { shardId: 's-2', cases: [cases[1]!, cases[2]!, cases[3]!] },
    ]);
    const missing = inventoryFor([
      { shardId: 's-1', cases: [cases[0]!, cases[1]!] },
      { shardId: 's-2', cases: [cases[2]!] },
    ]);
    const unexpectedCase = inventoryFor([
      { shardId: 's-1', cases: [cases[0]!, cases[1]!] },
      { shardId: 's-2', cases: [cases[2]!, cases[3]!, makeCase('case-5', [])] },
    ]);

    expect(() => compareShardedFusionRuns(expectedCaseIds, valid, overlapping, 0)).toThrow(
      /overlapping|duplicate/i,
    );
    expect(() => compareShardedFusionRuns(expectedCaseIds, valid, missing, 0)).toThrow(
      /missing expected case/i,
    );
    expect(() => compareShardedFusionRuns(expectedCaseIds, valid, unexpectedCase, 0)).toThrow(
      /unexpected case/i,
    );
    expect(() => compareShardedFusionRuns([], valid, valid, 0)).toThrow();
    expect(() => compareShardedFusionRuns(['case-1', 'case-1'], valid, valid, 0)).toThrow();
  });

  it('rejects conflicting corpus revisions within a mode and across modes', () => {
    const cases = baseCases();
    const valid = inventoryFor([
      { shardId: 's-1', cases: [cases[0]!, cases[1]!] },
      { shardId: 's-2', cases: [cases[2]!, cases[3]!] },
    ]);
    const intraModeConflict = inventoryFor([
      { shardId: 's-1', cases: [cases[0]!, cases[1]!], corpusRevision: 'corpus-r1' },
      { shardId: 's-2', cases: [cases[2]!, cases[3]!], corpusRevision: 'corpus-r2' },
    ]);
    const crossModeConflict = inventoryFor([
      { shardId: 's-1', cases: [cases[0]!, cases[1]!], corpusRevision: 'corpus-r2' },
      { shardId: 's-2', cases: [cases[2]!, cases[3]!], corpusRevision: 'corpus-r2' },
    ]);

    expect(() => compareShardedFusionRuns(expectedCaseIds, valid, intraModeConflict, 0)).toThrow(
      /conflicting corpus revision/i,
    );
    expect(() => compareShardedFusionRuns(expectedCaseIds, valid, crossModeConflict, 0)).toThrow(
      /conflicting corpus revision/i,
    );
  });

  it('preserves per-case input digests and returns unavailable on digest mismatch', () => {
    const cases = baseCases();
    const dedicated = inventoryFor([
      { shardId: 'd-1', cases: [cases[0]!, cases[1]!] },
      { shardId: 'd-2', cases: [cases[2]!, cases[3]!] },
    ]);
    const fused = inventoryFor([
      { shardId: 'f-1', cases: [cases[3]!, cases[2]!] },
      { shardId: 'f-2', cases: [cases[1]!, cases[0]!] },
    ]);
    fused.shards[1]!.fixture.caseInputs[1]!.inputDigest = 'tampered-digest';

    const result = compareShardedFusionRuns(expectedCaseIds, dedicated, fused, 10);
    expect(result).toEqual({
      status: 'unavailable',
      reason: 'input-mismatch',
    });
  });

  it('rejects missing or duplicate per-case digest bindings inside a shard', () => {
    const cases = baseCases();
    const valid = inventoryFor([
      { shardId: 's-1', cases: [cases[0]!, cases[1]!] },
      { shardId: 's-2', cases: [cases[2]!, cases[3]!] },
    ]);
    const missingBinding = inventoryFor([
      { shardId: 's-1', cases: [cases[0]!, cases[1]!] },
      { shardId: 's-2', cases: [cases[2]!, cases[3]!] },
    ]);
    missingBinding.shards[0]!.fixture.caseInputs.pop();

    const extraBinding = inventoryFor([
      { shardId: 's-1', cases: [cases[0]!, cases[1]!] },
      { shardId: 's-2', cases: [cases[2]!, cases[3]!] },
    ]);
    extraBinding.shards[0]!.fixture.caseInputs.push({
      caseId: 'case-3',
      inputDigest: 'digest-3',
    });

    expect(() => compareShardedFusionRuns(expectedCaseIds, valid, missingBinding, 0)).toThrow();
    expect(() => compareShardedFusionRuns(expectedCaseIds, valid, extraBinding, 0)).toThrow();
  });
});
