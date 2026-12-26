import { describe, expect, it } from 'vitest';
import {
  evaluateRecoveryGuardEvidence,
  recoveryGuardCiEvidenceText,
} from '../src/recovery-guard-evidence.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = {
  fingerprint: 'backup-gap',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
};
const item = {
  ...scope,
  fingerprint: finding.fingerprint,
  tier: 1 as const,
  source: 'test' as const,
  reproduced: true,
};

describe('RecoveryGuard trusted CI snapshot', () => {
  it('raises only a matching reproduced result, preserving stronger existing evidence', () => {
    expect(
      evaluateRecoveryGuardEvidence({ scope, complete: true, evidence: [item] }, finding, scope)
        .evidenceLevel,
    ).toBe('test_reproduced');
    expect(
      evaluateRecoveryGuardEvidence(
        { scope, complete: true, evidence: [{ ...item, tier: 2, source: 'runtime' }] },
        finding,
        scope,
      ).evidenceLevel,
    ).toBe('runtime_verified');
    expect(
      evaluateRecoveryGuardEvidence(
        {
          scope,
          complete: true,
          evidence: [
            { ...item, fingerprint: 'other' },
            { ...item, reproduced: false },
          ],
        },
        finding,
        scope,
      ).evidenceLevel,
    ).toBe('model_inferred');
    expect(
      evaluateRecoveryGuardEvidence(
        { scope, complete: true, evidence: [item] },
        { ...finding, evidenceLevel: 'runtime_verified' },
        scope,
      ).evidenceLevel,
    ).toBe('runtime_verified');
  });
  it('distinguishes no CI from an incomplete snapshot for both presentation contexts', () => {
    const empty = evaluateRecoveryGuardEvidence(
      { scope, complete: true, evidence: [] },
      finding,
      scope,
    );
    expect(empty.ciEvidence).toBe('none');
    expect(recoveryGuardCiEvidenceText(empty.ciEvidence)).toBe('No CI evidence is available.');
    const partial = evaluateRecoveryGuardEvidence(
      { scope, complete: false, evidence: [item] },
      finding,
      scope,
    );
    expect(partial).toEqual({ evidenceLevel: 'model_inferred', ciEvidence: 'unknown' });
    expect(recoveryGuardCiEvidenceText(partial.ciEvidence)).toBe(
      'CI evidence availability is unknown.',
    );
  });
  it('rejects mismatched review, finding or item scope and invalid tiers', () => {
    for (const change of [
      { installationId: 3 },
      { repositoryId: 3 },
      { headSha: 'b'.repeat(40) },
      { tier: 0 },
    ]) {
      expect(() =>
        evaluateRecoveryGuardEvidence(
          { scope, complete: true, evidence: [{ ...item, ...change }] } as never,
          finding,
          scope,
        ),
      ).toThrow();
    }
    expect(() =>
      evaluateRecoveryGuardEvidence({ scope, complete: true, evidence: [] }, finding, {
        ...scope,
        headSha: 'b'.repeat(40),
      }),
    ).toThrow();
    expect(() =>
      evaluateRecoveryGuardEvidence(
        { scope, complete: true, evidence: [] },
        { ...finding, headSha: 'b'.repeat(40) },
        scope,
      ),
    ).toThrow();
  });
});
