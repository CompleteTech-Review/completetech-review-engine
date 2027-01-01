import { describe, expect, it } from 'vitest';
import { assessPlatformProjectTestCompleteness } from '../src/platform-project-test-completeness.js';

const scope = { installationId: 11, repositoryId: 22, headSha: 'a'.repeat(40) };
const finding = {
  id: 'finding-safari-submit',
  headSha: scope.headSha,
  evidenceLevel: 'static_tool' as const,
};

function result(overrides: Record<string, unknown> = {}) {
  return {
    ...scope,
    project: 'chromium',
    testId: 'checkout/submit',
    title: 'submits checkout form',
    kind: 'test' as const,
    status: 'passed' as const,
    verified: true,
    evidenceRef: 'pw-ref-1',
    ...overrides,
  };
}

function association(overrides: Record<string, unknown> = {}) {
  return {
    ...scope,
    project: 'webkit',
    testId: 'checkout/submit',
    findingId: finding.id,
    verified: true,
    ...overrides,
  };
}

describe('assessPlatformProjectTestCompleteness', () => {
  it('finds a missing required test even when another test ran in that project', () => {
    const assessment = assessPlatformProjectTestCompleteness({
      scope,
      finding,
      expectedTests: [
        { project: 'chromium', testIds: ['checkout/submit', 'checkout/refund'] },
        { project: 'webkit', testIds: ['checkout/submit'] },
      ],
      complete: true,
      associations: [association({ project: 'chromium', testId: 'checkout/submit' })],
      results: [result({ project: 'chromium', testId: 'checkout/submit' })],
    });

    expect(assessment.missingTests).toEqual([
      { project: 'chromium', testId: 'checkout/refund' },
      { project: 'webkit', testId: 'checkout/submit' },
    ]);
    expect(assessment.complete).toBe(false);
  });

  it('keeps the same test isolated across projects and ignores display-title matches', () => {
    const assessment = assessPlatformProjectTestCompleteness({
      scope,
      finding,
      expectedTests: [
        { project: 'chromium', testIds: ['checkout/submit'] },
        { project: 'webkit', testIds: ['checkout/submit'] },
      ],
      complete: true,
      associations: [association({ project: 'webkit' })],
      results: [result({ project: 'chromium', status: 'failed', title: 'different title' })],
    });

    expect(assessment.missingTests).toEqual([{ project: 'webkit', testId: 'checkout/submit' }]);
    expect(assessment.evidenceLevel).toBe('static_tool');
    expect(assessment.evidenceRefs).toEqual([]);
  });

  it('retains skipped and conflicting project/test pairs while preserving an independent failure', () => {
    const assessment = assessPlatformProjectTestCompleteness({
      scope,
      finding,
      expectedTests: [
        { project: 'webkit', testIds: ['checkout/submit', 'checkout/refund', 'checkout/cancel'] },
      ],
      complete: true,
      associations: [
        association({ testId: 'checkout/submit' }),
        association({ testId: 'checkout/refund' }),
        association({ testId: 'checkout/cancel' }),
      ],
      results: [
        result({
          project: 'webkit',
          testId: 'checkout/submit',
          status: 'failed',
          evidenceRef: 'pw-fail',
        }),
        result({
          project: 'webkit',
          testId: 'checkout/refund',
          status: 'skipped',
          evidenceRef: 'pw-skip',
        }),
        result({
          project: 'webkit',
          testId: 'checkout/cancel',
          status: 'failed',
          evidenceRef: 'pw-conflict-fail',
        }),
        result({
          project: 'webkit',
          testId: 'checkout/cancel',
          status: 'passed',
          evidenceRef: 'pw-conflict-pass',
        }),
      ],
    });

    expect(assessment.skippedTests).toEqual([{ project: 'webkit', testId: 'checkout/refund' }]);
    expect(assessment.conflictingTests).toEqual([{ project: 'webkit', testId: 'checkout/cancel' }]);
    expect(assessment.evidenceLevel).toBe('test_reproduced');
    expect(assessment.evidenceRefs).toEqual(['pw-fail']);
    expect(assessment.card).toContain('incomplete');
  });

  it('rejects duplicate expected tests and duplicate project roster entries', () => {
    const base = { scope, finding, complete: true, associations: [], results: [] };
    expect(() =>
      assessPlatformProjectTestCompleteness({
        ...base,
        expectedTests: [{ project: 'webkit', testIds: ['x', 'x'] }],
      }),
    ).toThrow();
    expect(() =>
      assessPlatformProjectTestCompleteness({
        ...base,
        expectedTests: [
          { project: 'webkit', testIds: ['x'] },
          { project: 'webkit', testIds: ['y'] },
        ],
      }),
    ).toThrow();
  });

  it('keeps build results separate from test execution and says when evidence is absent', () => {
    const assessment = assessPlatformProjectTestCompleteness({
      scope,
      finding,
      expectedTests: [{ project: 'webkit', testIds: ['checkout/submit'] }],
      complete: true,
      associations: [],
      results: [
        result({ project: 'webkit', kind: 'build', status: 'failed' }),
        result({ project: 'webkit', status: 'passed' }),
      ],
    });

    expect(assessment.missingTests).toEqual([]);
    expect(assessment.ignoredBuildFailures).toBe(1);
    expect(assessment.card).toContain('No CI evidence is available');
  });

  it('rejects repository, installation and reviewed-head mismatches', () => {
    const base = {
      scope,
      finding,
      expectedTests: [{ project: 'webkit', testIds: ['checkout/submit'] }],
      complete: true,
      associations: [],
      results: [],
    };
    expect(() =>
      assessPlatformProjectTestCompleteness({
        ...base,
        results: [result({ project: 'webkit', repositoryId: 99 })],
      }),
    ).toThrow('scope mismatch');
    expect(() =>
      assessPlatformProjectTestCompleteness({
        ...base,
        associations: [association({ installationId: 99 })],
      }),
    ).toThrow('scope mismatch');
    expect(() =>
      assessPlatformProjectTestCompleteness({
        ...base,
        finding: { ...finding, headSha: 'b'.repeat(40) },
      }),
    ).toThrow('scope mismatch');
  });

  it('retains stronger findings and does not infer a complete roster from an incomplete snapshot', () => {
    const assessment = assessPlatformProjectTestCompleteness({
      scope,
      finding: { ...finding, evidenceLevel: 'runtime_verified' },
      expectedTests: [{ project: 'webkit', testIds: ['checkout/submit'] }],
      complete: false,
      associations: [association()],
      results: [result({ project: 'webkit', status: 'failed' })],
    });

    expect(assessment.evidenceLevel).toBe('runtime_verified');
    expect(assessment.complete).toBe(false);
    expect(assessment.card).toContain('incomplete');
  });
});
