import { describe, expect, it } from 'vitest';
import type { FusionRun } from '../src/fusion-quality-comparison.js';
import {
  comparePairedFusionInputs,
  type PairedFusionFixture,
} from '../src/paired-fusion-inputs.js';

const run = (): FusionRun => ({
  cases: [
    {
      caseId: 'one',
      agents: ['alpha', 'beta'],
      completed: true,
      findings: [
        { findingId: 'x', agentId: 'alpha' },
        { findingId: 'y', agentId: 'beta' },
      ],
    },
    { caseId: 'clean', agents: ['alpha'], completed: true, findings: [] },
  ],
});

const fixture = (input: Partial<PairedFusionFixture> = {}): PairedFusionFixture => ({
  corpusRevision: 'corpus-r1',
  run: run(),
  caseInputs: [
    { caseId: 'one', inputDigest: 'digest-one' },
    { caseId: 'clean', inputDigest: 'digest-clean' },
  ],
  ...input,
});

describe('paired fusion input provenance', () => {
  it('delegates matching records and preserves scorer results for reordered pairs', () => {
    const dedicated = fixture();
    const fused = fixture();
    fused.run.cases.reverse();
    fused.caseInputs.reverse();
    expect(comparePairedFusionInputs(dedicated, fused, 0)).toMatchObject({
      status: 'complete',
      passed: true,
    });
  });

  it('reports unavailable when identical case IDs have different input digests', () => {
    const fused = fixture();
    fused.caseInputs[0]!.inputDigest = 'changed-input';
    expect(comparePairedFusionInputs(fixture(), fused, 0)).toEqual({
      status: 'unavailable',
      reason: 'input-mismatch',
    });
  });

  it('reports unavailable for missing records, revision, or case bindings', () => {
    const missingCase = fixture();
    missingCase.caseInputs.pop();
    const missingDigest = fixture();
    missingDigest.caseInputs[0]!.inputDigest = '';
    const duplicateCase = fixture();
    duplicateCase.caseInputs.push({ caseId: 'one', inputDigest: 'other' });
    const differentRevision = fixture({ corpusRevision: 'corpus-r2' });
    for (const fused of [missingCase, missingDigest, duplicateCase, differentRevision]) {
      expect(comparePairedFusionInputs(fixture(), fused, 1)).toMatchObject({
        status: 'unavailable',
      });
    }
    expect(comparePairedFusionInputs(fixture(), undefined, 1)).toMatchObject({
      status: 'unavailable',
    });
  });

  it('keeps reassigned findings and caller supplied inclusive tolerance semantics', () => {
    const fused = fixture();
    fused.run.cases[0]!.findings[0]!.agentId = 'beta';
    expect(comparePairedFusionInputs(fixture(), fused, 0)).toMatchObject({
      status: 'complete',
      passed: false,
      ownershipMatches: false,
      reassigned: [{ findingId: 'x', dedicatedAgentId: 'alpha', fusedAgentId: 'beta' }],
    });

    fused.run.cases[0]!.findings = [{ findingId: 'z', agentId: 'alpha' }];
    expect(comparePairedFusionInputs(fixture(), fused, 1)).toMatchObject({
      status: 'complete',
      passed: false,
      withinTolerance: false,
    });
    expect(comparePairedFusionInputs(fixture(), fused, 3)).toMatchObject({
      status: 'complete',
      passed: true,
      withinTolerance: true,
    });
  });
});
