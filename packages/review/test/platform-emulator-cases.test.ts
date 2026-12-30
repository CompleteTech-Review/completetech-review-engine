import { describe, expect, it } from 'vitest';
import { assessPlatformEmulatorCases } from '../src/platform-emulator-cases.js';

const scope = { installationId: 11, repositoryId: 22, headSha: 'a'.repeat(40) };
const finding = {
  id: 'finding-mobile-submit',
  headSha: scope.headSha,
  evidenceLevel: 'static_tool' as const,
};
const target = { platform: 'android', version: '15', deviceProfile: 'Pixel 9' };

function makeResult(overrides: Record<string, unknown> = {}) {
  return {
    ...scope,
    ...target,
    suite: 'checkout',
    caseId: 'submit-order',
    kind: 'test' as const,
    status: 'passed' as const,
    verified: true,
    evidenceRef: 'run-ref-1',
    ...overrides,
  };
}

function makeAssociation(overrides: Record<string, unknown> = {}) {
  return {
    ...scope,
    ...target,
    suite: 'checkout',
    caseId: 'submit-order',
    findingId: finding.id,
    verified: true,
    ...overrides,
  };
}

describe('assessPlatformEmulatorCases', () => {
  it('promotes a verified matching failure only for the same target, suite and case', () => {
    const result = assessPlatformEmulatorCases({
      scope,
      finding,
      expectedTargets: [target],
      complete: true,
      associations: [makeAssociation()],
      results: [makeResult({ status: 'failed', evidenceRef: 'device-log-secret' })],
    });

    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceRefs).toEqual(['device-log-secret']);
    expect(result.card).toBe('Matching CI evidence supports this finding.');
    expect(result.summary).toBe(result.card);
    expect(result.card).not.toContain('device-log-secret');
    expect(result.summary).not.toContain('device-log-secret');
  });

  it('isolates identical case names across device profiles', () => {
    const otherTarget = { ...target, deviceProfile: 'Pixel Tablet' };
    const result = assessPlatformEmulatorCases({
      scope,
      finding,
      expectedTargets: [target, otherTarget],
      complete: true,
      associations: [makeAssociation()],
      results: [
        makeResult({ status: 'passed', evidenceRef: 'matched-device-pass' }),
        makeResult({ ...otherTarget, status: 'failed', evidenceRef: 'other-device' }),
      ],
    });
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
    expect(result.card).toContain('none reproduces');
  });

  it('keeps build errors, skipped targets and incomplete discovery distinct', () => {
    const result = assessPlatformEmulatorCases({
      scope,
      finding,
      expectedTargets: [target],
      complete: false,
      associations: [makeAssociation()],
      results: [makeResult({ kind: 'build', status: 'failed' }), makeResult({ status: 'skipped' })],
    });
    expect(result.ignoredBuildFailures).toBe(1);
    expect(result.skippedTargets).toEqual([target]);
    expect(result.complete).toBe(false);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.card).toContain('incomplete');
    expect(result.summary).toBe(result.card);
  });

  it('distinguishes complete absence from uncorrelated failures and missing targets', () => {
    const absent = assessPlatformEmulatorCases({
      scope,
      finding,
      expectedTargets: [target],
      complete: true,
      associations: [],
      results: [makeResult({ status: 'passed' })],
    });
    expect(absent.card).toBe('No CI evidence is available for this review.');
    expect(absent.missingTargets).toEqual([]);

    const undiscovered = assessPlatformEmulatorCases({
      scope,
      finding,
      expectedTargets: [target],
      complete: true,
      associations: [],
      results: [],
    });
    expect(undiscovered.complete).toBe(false);
    expect(undiscovered.missingTargets).toEqual([target]);
    expect(undiscovered.card).toContain('unknown');

    const uncorrelated = assessPlatformEmulatorCases({
      scope,
      finding,
      expectedTargets: [target],
      complete: true,
      associations: [makeAssociation({ suite: 'other-suite' })],
      results: [
        makeResult({ status: 'failed' }),
        makeResult({ suite: 'other-suite', status: 'passed' }),
      ],
    });
    expect(uncorrelated.evidenceLevel).toBe('static_tool');
    expect(uncorrelated.evidenceRefs).toEqual([]);
    expect(uncorrelated.ignoredUncorrelatedFailures).toBe(1);
    expect(uncorrelated.card).toContain('none reproduces');
  });

  it('rejects stale scope and target records without platform identity', () => {
    expect(() =>
      assessPlatformEmulatorCases({
        scope,
        finding: { ...finding, headSha: 'b'.repeat(40) },
        expectedTargets: [target],
        complete: true,
        associations: [],
        results: [],
      }),
    ).toThrow('scope mismatch');
    expect(() =>
      assessPlatformEmulatorCases({
        scope,
        finding,
        expectedTargets: [{ platform: 'android', version: '15' }],
        complete: true,
        associations: [],
        results: [],
      }),
    ).toThrow();
  });

  it('treats conflicting retries as inconclusive and preserves stronger evidence', () => {
    const result = assessPlatformEmulatorCases({
      scope,
      finding: { ...finding, evidenceLevel: 'runtime_verified' },
      expectedTargets: [target],
      complete: true,
      associations: [makeAssociation()],
      results: [
        makeResult({ status: 'failed' }),
        makeResult({ status: 'passed', evidenceRef: 'run-ref-2' }),
      ],
    });
    expect(result.evidenceLevel).toBe('runtime_verified');
    expect(result.evidenceRefs).toEqual([]);
    expect(result.repeatedCases[0]).toMatchObject({ count: 2, conflict: true });
    expect(result.card).not.toContain('run-ref-');
  });

  it('expands matching cases only for the finding being assessed', () => {
    const results = Array.from({ length: 501 }, (_, index) =>
      makeResult({ status: 'failed', evidenceRef: `run-ref-${index}` }),
    );
    const result = assessPlatformEmulatorCases({
      scope,
      finding,
      expectedTargets: [target],
      complete: true,
      associations: [makeAssociation(), makeAssociation({ findingId: 'another-finding' })],
      results,
    });
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceRefs).toHaveLength(501);
  });
});
