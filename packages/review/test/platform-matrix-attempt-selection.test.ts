import { describe, expect, it } from 'vitest';
import { selectPlatformMatrixAttempts } from '../src/platform-matrix-attempt-selection.js';

const scope = { installationId: 11, repositoryId: 22, headSha: 'a'.repeat(40) };
const finding = {
  id: 'finding-submit',
  headSha: scope.headSha,
  evidenceLevel: 'static_tool' as const,
};

function authorization(
  project: string,
  testId: string,
  attemptId: string,
  overrides: Record<string, unknown> = {},
) {
  return { ...scope, project, testId, attemptId, ...overrides };
}

function result(
  project: string,
  testId: string,
  attemptId: string,
  status: string,
  evidenceRef: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    ...scope,
    project,
    testId,
    attemptId,
    title: 'submits checkout form',
    kind: 'test',
    status,
    verified: true,
    evidenceRef,
    ...overrides,
  };
}

function association(project: string, testId: string) {
  return { ...scope, project, testId, findingId: finding.id, verified: true };
}

describe('selectPlatformMatrixAttempts', () => {
  it('selects an authorized successful retry while preserving an unretried project failure', () => {
    const assessment = selectPlatformMatrixAttempts({
      scope,
      finding,
      expectedProjects: ['chromium', 'webkit'],
      complete: true,
      authorizedAttempts: [
        authorization('chromium', 'checkout/submit', 'chromium-retry'),
        authorization('webkit', 'checkout/submit', 'webkit-first'),
      ],
      associations: [
        association('chromium', 'checkout/submit'),
        association('webkit', 'checkout/submit'),
      ],
      results: [
        result('chromium', 'checkout/submit', 'chromium-first', 'failed', 'old-failure'),
        result('chromium', 'checkout/submit', 'chromium-retry', 'passed', 'retry-pass'),
        result('webkit', 'checkout/submit', 'webkit-first', 'failed', 'webkit-failure'),
      ],
    });
    expect(assessment.coverage.evidenceLevel).toBe('test_reproduced');
    expect(assessment.coverage.evidenceRefs).toEqual(['webkit-failure']);
    expect(assessment.coverage.executedProjects).toEqual(['chromium', 'webkit']);
    expect(assessment.coverage.card).toBe('Matching CI evidence supports this finding.');
    expect(assessment.coverage.summary).toBe(assessment.coverage.card);
    expect(assessment.selectedResults.map((item) => item.evidenceRef)).toEqual([
      'retry-pass',
      'webkit-failure',
    ]);
    expect(assessment.missingSelectedResults).toEqual([]);
  });

  it('matches test IDs separately when titles are shared across projects', () => {
    const assessment = selectPlatformMatrixAttempts({
      scope,
      finding,
      expectedProjects: ['chromium', 'webkit'],
      complete: true,
      authorizedAttempts: [authorization('webkit', 'same-id', 'webkit-pass')],
      associations: [association('chromium', 'same-id'), association('webkit', 'same-id')],
      results: [
        result('chromium', 'same-id', 'chromium-fail', 'failed', 'chromium-ref'),
        result('webkit', 'same-id', 'webkit-pass', 'passed', 'webkit-ref'),
      ],
    });
    expect(assessment.coverage.evidenceRefs).toEqual([]);
    expect(assessment.coverage.evidenceLevel).toBe('static_tool');
    expect(assessment.selectedResults.map((item) => item.project)).toEqual(['webkit']);
  });

  it('distinguishes an absent selected result from an explicitly skipped selected test', () => {
    const assessment = selectPlatformMatrixAttempts({
      scope,
      finding,
      expectedProjects: ['chromium', 'webkit', 'firefox'],
      complete: true,
      authorizedAttempts: [
        authorization('chromium', 'checkout/submit', 'missing'),
        authorization('webkit', 'checkout/submit', 'skipped'),
      ],
      associations: [],
      results: [result('webkit', 'checkout/submit', 'skipped', 'skipped', 'skip-ref')],
    });
    expect(assessment.missingSelectedResults).toEqual([
      authorization('chromium', 'checkout/submit', 'missing'),
    ]);
    expect(assessment.coverage.missingProjects).toEqual(['chromium', 'firefox']);
    expect(assessment.coverage.skippedProjects).toEqual(['webkit']);
    expect(assessment.coverage.complete).toBe(false);
    expect(assessment.coverage.card).toContain('incomplete');
    expect(assessment.coverage.summary).toBe(assessment.coverage.card);
  });

  it('keeps conflict accounting among duplicate records in the chosen attempt only', () => {
    const assessment = selectPlatformMatrixAttempts({
      scope,
      finding,
      expectedProjects: ['webkit'],
      complete: true,
      authorizedAttempts: [authorization('webkit', 'checkout/submit', 'retry-2')],
      associations: [association('webkit', 'checkout/submit')],
      results: [
        result('webkit', 'checkout/submit', 'retry-1', 'failed', 'old-failure'),
        result('webkit', 'checkout/submit', 'retry-2', 'failed', 'retry-failure'),
        result('webkit', 'checkout/submit', 'retry-2', 'passed', 'retry-pass'),
      ],
    });
    expect(assessment.coverage.repeatedResults).toEqual([
      {
        project: 'webkit',
        testId: 'checkout/submit',
        count: 2,
        statuses: ['failed', 'passed'],
        conflict: true,
      },
    ]);
    expect(assessment.coverage.evidenceRefs).toEqual([]);
  });

  it('does not promote build-only, unverified or unrelated evidence', () => {
    const assessment = selectPlatformMatrixAttempts({
      scope,
      finding,
      expectedProjects: ['webkit'],
      complete: true,
      authorizedAttempts: [authorization('webkit', 'checkout/submit', 'chosen')],
      associations: [association('webkit', 'checkout/submit')],
      results: [
        result('webkit', 'checkout/submit', 'chosen', 'failed', 'build', { kind: 'build' }),
        result('webkit', 'checkout/submit', 'chosen', 'failed', 'unverified', { verified: false }),
      ],
    });
    expect(assessment.coverage.evidenceLevel).toBe('static_tool');
    expect(assessment.coverage.ignoredBuildFailures).toBe(1);
    expect(assessment.coverage.ignoredUnverifiedResults).toBe(1);
    expect(assessment.coverage.card).toContain('unknown');
    expect(assessment.coverage.card).toContain('incomplete');
    expect(assessment.coverage.summary).toBe(assessment.coverage.card);
  });

  it('rejects authorization or selected result scope mismatches', () => {
    expect(() =>
      selectPlatformMatrixAttempts({
        scope,
        finding,
        expectedProjects: ['webkit'],
        complete: true,
        authorizedAttempts: [
          authorization('webkit', 'checkout/submit', 'chosen', { headSha: 'b'.repeat(40) }),
        ],
        associations: [],
        results: [],
      }),
    ).toThrow('scope mismatch');
    expect(() =>
      selectPlatformMatrixAttempts({
        scope,
        finding,
        expectedProjects: ['webkit'],
        complete: true,
        authorizedAttempts: [authorization('webkit', 'checkout/submit', 'chosen')],
        associations: [],
        results: [
          result('webkit', 'checkout/submit', 'chosen', 'failed', 'stale', {
            headSha: 'b'.repeat(40),
          }),
        ],
      }),
    ).toThrow('scope mismatch');
  });
});
