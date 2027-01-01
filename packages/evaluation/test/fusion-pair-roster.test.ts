import { describe, expect, it } from 'vitest';
import type { FusionRun } from '../src/fusion-quality-comparison.js';
import { compareFusionPairRoster, type ExpectedFusionRoster } from '../src/fusion-pair-roster.js';
import type { PairedFusionFixture } from '../src/paired-fusion-inputs.js';

const run = (): FusionRun => ({
  cases: [
    {
      caseId: 'one',
      agents: ['alpha', 'beta'],
      completed: true,
      findings: [{ findingId: 'same', agentId: 'alpha' }],
    },
    {
      caseId: 'two',
      agents: ['alpha'],
      completed: true,
      findings: [{ findingId: 'same', agentId: 'alpha' }],
    },
  ],
});

const expected = (): ExpectedFusionRoster => ({
  corpusRevision: 'corpus-r7',
  cases: [
    { caseId: 'one', inputDigest: 'digest-one', agents: ['alpha', 'beta'] },
    { caseId: 'two', inputDigest: 'digest-two', agents: ['alpha'] },
  ],
});

const fixture = (): PairedFusionFixture => ({
  corpusRevision: 'corpus-r7',
  run: run(),
  caseInputs: [
    { caseId: 'one', inputDigest: 'digest-one' },
    { caseId: 'two', inputDigest: 'digest-two' },
  ],
});

const mismatch = { status: 'unavailable', reason: 'input-mismatch' } as const;

describe('fusion pair expected roster', () => {
  it('rejects symmetric omission of a corpus case', () => {
    const dedicated = fixture();
    const fused = fixture();
    for (const candidate of [dedicated, fused]) {
      candidate.run.cases.pop();
      candidate.caseInputs.pop();
    }
    expect(compareFusionPairRoster(dedicated, fused, expected(), 0)).toEqual(mismatch);
  });

  it('rejects unexpected cases even when both runs contain them', () => {
    const dedicated = fixture();
    const fused = fixture();
    for (const candidate of [dedicated, fused]) {
      candidate.run.cases.push({
        caseId: 'extra',
        agents: ['alpha'],
        completed: true,
        findings: [],
      });
      candidate.caseInputs.push({ caseId: 'extra', inputDigest: 'digest-extra' });
    }
    expect(compareFusionPairRoster(dedicated, fused, expected(), 0)).toEqual(mismatch);
  });

  it('rejects an agent dropped from both sides', () => {
    const dedicated = fixture();
    const fused = fixture();
    dedicated.run.cases[0]!.agents = ['alpha'];
    fused.run.cases[0]!.agents = ['alpha'];
    expect(compareFusionPairRoster(dedicated, fused, expected(), 0)).toEqual(mismatch);
  });

  it('keeps identical finding IDs distinct by case and accepts reordered inputs', () => {
    const dedicated = fixture();
    const fused = fixture();
    dedicated.run.cases.reverse();
    fused.run.cases.reverse();
    dedicated.caseInputs.reverse();
    fused.caseInputs.reverse();
    expect(compareFusionPairRoster(dedicated, fused, expected(), 0)).toMatchObject({
      status: 'complete',
      passed: true,
      lost: [],
      extra: [],
    });
  });

  it('retains reassignment failure at the inclusive lost-plus-extra tolerance boundary', () => {
    const dedicated = fixture();
    const fused = fixture();
    fused.run.cases[0]!.findings = [{ findingId: 'same', agentId: 'beta' }];
    expect(compareFusionPairRoster(dedicated, fused, expected(), 0)).toMatchObject({
      status: 'complete',
      passed: false,
      withinTolerance: true,
      ownershipMatches: false,
      reassigned: [
        {
          caseId: 'one',
          findingId: 'same',
          dedicatedAgentId: 'alpha',
          fusedAgentId: 'beta',
        },
      ],
    });

    fused.run.cases[0]!.findings = [];
    expect(compareFusionPairRoster(dedicated, fused, expected(), 1)).toMatchObject({
      status: 'complete',
      passed: true,
      withinTolerance: true,
      lost: [{ caseId: 'one', findingId: 'same', agentId: 'alpha' }],
    });
  });
});
