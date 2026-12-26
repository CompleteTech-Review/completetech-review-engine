import { describe, expect, it } from 'vitest';
import {
  evaluatePipelineGuardEvidence,
  pipelineGuardCiEvidenceText,
} from '../src/pipeline-guard-evidence.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = {
  fingerprint: 'finding-1',
  headSha: scope.headSha,
  evidenceLevel: 'static_tool' as const,
};
const evidence = {
  ...scope,
  fingerprint: finding.fingerprint,
  tier: 1 as const,
  source: 'test' as const,
  reproduced: true,
};

describe('PipelineGuard CI evidence evaluation', () => {
  it('provides plain wording for each availability state', () => {
    expect(pipelineGuardCiEvidenceText('none')).toBe('No CI evidence is available.');
    expect(pipelineGuardCiEvidenceText('unknown')).toBe('CI evidence availability is unknown.');
    expect(pipelineGuardCiEvidenceText('available')).toBe('CI evidence is available.');
  });
  it('raises only matching reproduced test or runtime evidence without downgrading', () => {
    expect(
      evaluatePipelineGuardEvidence({ scope, complete: true, evidence: [evidence] }, finding),
    ).toEqual({ evidenceLevel: 'test_reproduced', ciEvidence: 'available' });
    expect(
      evaluatePipelineGuardEvidence(
        { scope, complete: true, evidence: [{ ...evidence, tier: 2, source: 'runtime' }] },
        finding,
      ).evidenceLevel,
    ).toBe('runtime_verified');
    expect(
      evaluatePipelineGuardEvidence(
        { scope, complete: true, evidence: [evidence] },
        { ...finding, evidenceLevel: 'runtime_verified' },
      ).evidenceLevel,
    ).toBe('runtime_verified');
    expect(
      evaluatePipelineGuardEvidence(
        {
          scope,
          complete: true,
          evidence: [
            { ...evidence, fingerprint: 'other' },
            { ...evidence, reproduced: false },
          ],
        },
        finding,
      ).evidenceLevel,
    ).toBe('static_tool');
  });
  it('distinguishes a complete empty view from an incomplete view', () => {
    expect(
      evaluatePipelineGuardEvidence({ scope, complete: true, evidence: [] }, finding).ciEvidence,
    ).toBe('none');
    expect(
      evaluatePipelineGuardEvidence({ scope, complete: false, evidence: [] }, finding).ciEvidence,
    ).toBe('unknown');
    expect(
      evaluatePipelineGuardEvidence({ scope, complete: false, evidence: [evidence] }, finding),
    ).toEqual({ evidenceLevel: 'static_tool', ciEvidence: 'unknown' });
  });
  it('rejects scope mismatches and invalid tier before returning a result', () => {
    for (const change of [
      { installationId: 3 },
      { repositoryId: 3 },
      { headSha: 'b'.repeat(40) },
      { tier: 0 },
    ]) {
      expect(() =>
        evaluatePipelineGuardEvidence(
          { scope, complete: true, evidence: [{ ...evidence, ...change }] } as never,
          finding,
        ),
      ).toThrow();
    }
    expect(() =>
      evaluatePipelineGuardEvidence(
        { scope, complete: true, evidence: [] },
        { ...finding, headSha: 'b'.repeat(40) },
      ),
    ).toThrow();
  });
});
