import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assessPlatformMatrixCoverage } from '../src/platform-matrix-coverage.js';

const scope = {
  installationId: 11,
  repositoryId: 22,
  headSha: 'a'.repeat(40),
};

const finding = {
  id: 'finding-safari-submit',
  headSha: scope.headSha,
  evidenceLevel: 'static_tool' as const,
};

function makeResult(overrides: Record<string, unknown> = {}) {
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

function makeAssociation(overrides: Record<string, unknown> = {}) {
  return {
    ...scope,
    project: 'webkit',
    testId: 'checkout/submit',
    findingId: finding.id,
    verified: true,
    ...overrides,
  };
}

describe('assessPlatformMatrixCoverage', () => {
  it('keeps the existing matrix contract as the only Playwright projection', () => {
    for (const path of [
      '../src/platform-playwright-projects.ts',
      './platform-playwright-projects.test.ts',
      '../../../docs/architecture/platform-playwright-projects.md',
    ]) {
      expect(existsSync(new URL(path, import.meta.url))).toBe(false);
    }
    const result = assessPlatformMatrixCoverage({
      scope,
      finding,
      expectedProjects: ['webkit'],
      complete: true,
      associations: [makeAssociation()],
      results: [
        makeResult({ project: 'webkit', kind: 'build', status: 'failed' }),
        makeResult({ project: 'webkit', status: 'passed' }),
      ],
    });
    expect(result.ignoredBuildFailures).toBe(1);
    expect(result.evidenceLevel).toBe('static_tool');
  });

  it('bounds evidence when the same test is associated with several findings', () => {
    const result = assessPlatformMatrixCoverage({
      scope,
      finding,
      expectedProjects: ['webkit'],
      complete: true,
      associations: [makeAssociation(), makeAssociation({ findingId: 'other' })],
      results: Array.from({ length: 600 }, (_, i) =>
        makeResult({ project: 'webkit', status: 'failed', evidenceRef: `ref-${i}` }),
      ),
    });
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceRefs).toHaveLength(600);
  });

  it('promotes a finding only on a confirmed reproduction bound to scope, project and testId', () => {
    const result = assessPlatformMatrixCoverage({
      scope,
      finding,
      expectedProjects: ['chromium', 'webkit'],
      complete: true,
      associations: [makeAssociation({ project: 'webkit' })],
      results: [
        makeResult({ project: 'chromium', status: 'passed', evidenceRef: 'pw-chromium' }),
        makeResult({ project: 'webkit', status: 'failed', evidenceRef: 'pw-webkit' }),
      ],
    });

    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceRefs).toEqual(['pw-webkit']);
    expect(result.complete).toBe(true);
    expect(result.executedProjects).toEqual(['chromium', 'webkit']);
    expect(result.missingProjects).toEqual([]);
    expect(result.skippedProjects).toEqual([]);
    expect(result.card).toBe('Matching CI evidence supports this finding.');
    expect(result.summary).toBe(result.card);
  });

  it('keeps two projects with the same test title and testId isolated by project', () => {
    const result = assessPlatformMatrixCoverage({
      scope,
      finding,
      expectedProjects: ['chromium', 'webkit'],
      complete: true,
      associations: [makeAssociation({ project: 'webkit', testId: 'checkout/submit' })],
      results: [
        makeResult({
          project: 'chromium',
          testId: 'checkout/submit',
          title: 'submits checkout form',
          status: 'failed',
          evidenceRef: 'pw-chromium-fail',
        }),
        makeResult({
          project: 'webkit',
          testId: 'checkout/submit',
          title: 'submits checkout form',
          status: 'passed',
          evidenceRef: 'pw-webkit-pass',
        }),
      ],
    });

    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
    expect(result.card).toContain('none reproduces');
  });

  it('tracks missing and skipped browsers separately and retains incomplete wording', () => {
    const result = assessPlatformMatrixCoverage({
      scope,
      finding,
      expectedProjects: ['chromium', 'firefox', 'webkit'],
      complete: true,
      associations: [makeAssociation({ project: 'chromium' })],
      results: [
        makeResult({ project: 'chromium', status: 'failed', evidenceRef: 'pw-chromium' }),
        makeResult({ project: 'firefox', status: 'skipped', evidenceRef: 'pw-firefox-skip' }),
      ],
    });

    expect(result.complete).toBe(false);
    expect(result.executedProjects).toEqual(['chromium']);
    expect(result.missingProjects).toEqual(['webkit']);
    expect(result.skippedProjects).toEqual(['firefox']);
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceRefs).toEqual(['pw-chromium']);
    expect(result.card).toContain('incomplete');
    expect(result.summary).toBe(result.card);
  });

  it('retains incomplete wording when no project matches and a browser is missing', () => {
    const result = assessPlatformMatrixCoverage({
      scope,
      finding,
      expectedProjects: ['chromium', 'webkit'],
      complete: true,
      associations: [makeAssociation({ project: 'webkit' })],
      results: [makeResult({ project: 'chromium', status: 'passed', evidenceRef: 'pw-chromium' })],
    });

    expect(result.complete).toBe(false);
    expect(result.missingProjects).toEqual(['webkit']);
    expect(result.skippedProjects).toEqual([]);
    expect(result.card).toContain('unknown');
    expect(result.card).toContain('incomplete');
  });

  it('handles repeated consistent results and treats conflicting repeats as inconclusive', () => {
    const consistent = assessPlatformMatrixCoverage({
      scope,
      finding,
      expectedProjects: ['webkit'],
      complete: true,
      associations: [makeAssociation({ project: 'webkit' })],
      results: [
        makeResult({ project: 'webkit', status: 'failed', evidenceRef: 'pw-run-1' }),
        makeResult({ project: 'webkit', status: 'failed', evidenceRef: 'pw-run-2' }),
      ],
    });

    expect(consistent.evidenceLevel).toBe('test_reproduced');
    expect(consistent.evidenceRefs).toEqual(['pw-run-1', 'pw-run-2']);
    expect(consistent.repeatedResults).toEqual([
      {
        project: 'webkit',
        testId: 'checkout/submit',
        count: 2,
        statuses: ['failed'],
        conflict: false,
      },
    ]);

    const conflicting = assessPlatformMatrixCoverage({
      scope,
      finding,
      expectedProjects: ['webkit'],
      complete: true,
      associations: [makeAssociation({ project: 'webkit' })],
      results: [
        makeResult({ project: 'webkit', status: 'failed', evidenceRef: 'pw-attempt-1' }),
        makeResult({ project: 'webkit', status: 'passed', evidenceRef: 'pw-attempt-2' }),
      ],
    });

    expect(conflicting.evidenceLevel).toBe('static_tool');
    expect(conflicting.evidenceRefs).toEqual([]);
    expect(conflicting.repeatedResults).toEqual([
      {
        project: 'webkit',
        testId: 'checkout/submit',
        count: 2,
        statuses: ['failed', 'passed'],
        conflict: true,
      },
    ]);
  });

  it('rejects stale head SHA and installation or repository mismatches', () => {
    const staleSha = 'b'.repeat(40);

    expect(() =>
      assessPlatformMatrixCoverage({
        scope,
        finding: { ...finding, headSha: staleSha },
        expectedProjects: ['webkit'],
        complete: true,
        associations: [],
        results: [],
      }),
    ).toThrow('scope mismatch');

    expect(() =>
      assessPlatformMatrixCoverage({
        scope,
        finding,
        expectedProjects: ['webkit'],
        complete: true,
        associations: [],
        results: [makeResult({ project: 'webkit', headSha: staleSha })],
      }),
    ).toThrow('scope mismatch');

    expect(() =>
      assessPlatformMatrixCoverage({
        scope,
        finding,
        expectedProjects: ['webkit'],
        complete: true,
        associations: [makeAssociation({ headSha: staleSha })],
        results: [],
      }),
    ).toThrow('scope mismatch');

    expect(() =>
      assessPlatformMatrixCoverage({
        scope,
        finding,
        expectedProjects: ['webkit'],
        complete: true,
        associations: [],
        results: [makeResult({ project: 'webkit', installationId: 999 })],
      }),
    ).toThrow('scope mismatch');

    expect(() =>
      assessPlatformMatrixCoverage({
        scope,
        finding,
        expectedProjects: ['webkit'],
        complete: true,
        associations: [makeAssociation({ repositoryId: 999 })],
        results: [],
      }),
    ).toThrow('scope mismatch');
  });

  it('ignores unrelated failures, title-only matches, generic failed builds and unverified entries', () => {
    const result = assessPlatformMatrixCoverage({
      scope,
      finding,
      expectedProjects: ['webkit'],
      complete: true,
      associations: [
        makeAssociation({ project: 'webkit', testId: 'checkout/submit', verified: true }),
        makeAssociation({ project: 'webkit', testId: 'unverified/test', verified: false }),
      ],
      results: [
        makeResult({
          project: 'webkit',
          testId: 'other/test',
          title: 'submits checkout form',
          status: 'failed',
          evidenceRef: 'pw-title-only',
        }),
        makeResult({
          project: 'webkit',
          testId: 'checkout/submit',
          kind: 'build',
          status: 'failed',
          evidenceRef: 'pw-build-fail',
        }),
        makeResult({
          project: 'webkit',
          testId: 'checkout/submit',
          verified: false,
          status: 'failed',
          evidenceRef: 'pw-unverified-result',
        }),
        makeResult({
          project: 'webkit',
          testId: 'unverified/test',
          status: 'failed',
          evidenceRef: 'pw-unverified-assoc',
        }),
      ],
    });

    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
    expect(result.ignoredBuildFailures).toBe(1);
    expect(result.ignoredUnverifiedResults).toBe(1);
    expect(result.card).toBe('No CI evidence is available for this review.');
    expect(result.summary).toBe(result.card);
  });

  it('ignores unexpected projects outside the expected matrix and rejects duplicate expectations', () => {
    const result = assessPlatformMatrixCoverage({
      scope,
      finding,
      expectedProjects: ['chromium'],
      complete: true,
      associations: [makeAssociation({ project: 'mobile-safari' })],
      results: [
        makeResult({ project: 'chromium', status: 'passed', evidenceRef: 'pw-chromium' }),
        makeResult({ project: 'mobile-safari', status: 'failed', evidenceRef: 'pw-extra' }),
      ],
    });

    expect(result.unexpectedProjects).toEqual(['mobile-safari']);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);

    expect(() =>
      assessPlatformMatrixCoverage({
        scope,
        finding,
        expectedProjects: ['chromium', 'chromium'],
        complete: true,
        associations: [],
        results: [],
      }),
    ).toThrow();
  });

  it('cannot upgrade an already incomplete caller snapshot to complete', () => {
    const result = assessPlatformMatrixCoverage({
      scope,
      finding,
      expectedProjects: ['webkit'],
      complete: false,
      associations: [makeAssociation({ project: 'webkit' })],
      results: [makeResult({ project: 'webkit', status: 'passed', evidenceRef: 'pw-webkit' })],
    });

    expect(result.complete).toBe(false);
    expect(result.card).toContain('incomplete');
  });
});
