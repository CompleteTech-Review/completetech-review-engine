import { describe, expect, it } from 'vitest';
import { assessJourneyTraceAttempts } from '../src/journey-trace-attempts.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = {
  id: 'finding-1',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
};
const attempt = (overrides: Record<string, unknown> = {}) => ({
  ...scope,
  project: 'chromium',
  testId: 'checkout',
  attemptId: 'attempt-1',
  status: 'failed',
  findingId: finding.id,
  ...overrides,
});
const artifact = (overrides: Record<string, unknown> = {}) => ({
  ...attempt(),
  kind: 'trace',
  tier: 2,
  outcome: 'test_reproduced',
  evidenceRef: 'trace-1',
  ...overrides,
});
const assess = (artifacts: unknown[], attempts = [attempt()], complete = true) =>
  assessJourneyTraceAttempts({ scope, finding, complete, attempts, artifacts });

describe('JourneyWise duplicate artifact conflicts', () => {
  it.each([
    ['outcome', { outcome: 'runtime_verified' }],
    ['kind', { kind: 'screenshot' }],
    ['tier', { tier: 1 }],
  ])('rejects conflicting %s for a reference in either input order', (_field, change) => {
    const original = artifact();
    const conflict = artifact(change);
    for (const artifacts of [
      [original, conflict],
      [conflict, original],
    ]) {
      const result = assess(artifacts);
      expect(result.evidenceLevel).toBe('model_inferred');
      expect(result.assessments).toEqual([]);
      expect(result.unmatchedEvidenceRefs).toEqual(['trace-1']);
      expect(result.card).toBe(result.notice);
      expect(result.summary).toBe(result.notice);
      expect(result.notice).toContain('none matched this finding');
    }
  });

  it('collapses exact replay and retains the available matching evidence text', () => {
    const result = assess([artifact(), artifact()]);
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.assessments[0]?.evidenceRefs).toEqual(['trace-1']);
    expect(result.notice).toBe('Matching CI evidence was available.');
    expect(result.card).toBe(result.notice);
    expect(result.summary).toBe(result.notice);
    expect(result.unmatchedEvidenceRefs).toEqual([]);
  });

  it('keeps an independent valid trace when another reference conflicts', () => {
    const result = assess([
      artifact({ evidenceRef: 'conflicted', outcome: 'runtime_verified' }),
      artifact({ evidenceRef: 'conflicted', outcome: 'observed' }),
      artifact({ evidenceRef: 'clean', outcome: 'test_reproduced' }),
    ]);
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.assessments[0]?.evidenceRefs).toEqual(['clean']);
    expect(result.notice).toBe('Matching CI evidence was available.');
    expect(result.card).toBe(result.notice);
    expect(result.summary).toBe(result.notice);
    expect(result.unmatchedEvidenceRefs).toEqual(['conflicted']);
  });

  it('does not let a passing retry or same-named test in another project borrow evidence', () => {
    const retry = attempt({ attemptId: 'retry', status: 'passed', findingId: undefined });
    const webkit = attempt({ project: 'webkit', attemptId: 'webkit-attempt' });
    const result = assess(
      [
        artifact(),
        artifact({ ...retry, evidenceRef: 'retry-trace' }),
        artifact({ ...webkit, evidenceRef: 'webkit-trace', outcome: 'observed' }),
      ],
      [attempt(), retry, webkit],
    );
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.assessments.map(({ project, testId }) => ({ project, testId }))).toEqual([
      { project: 'chromium', testId: 'checkout' },
      { project: 'webkit', testId: 'checkout' },
    ]);
    expect(result.unmatchedEvidenceRefs).toEqual(['retry-trace']);
  });

  it('keeps unmatched references informational and reports incomplete availability', () => {
    const result = assess(
      [artifact({ attemptId: 'unknown', evidenceRef: 'orphan' })],
      [attempt()],
      false,
    );
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.assessments).toEqual([]);
    expect(result.unmatchedEvidenceRefs).toEqual(['orphan']);
    expect(result.notice).toBe(
      'The CI evidence snapshot is incomplete; no match was found in the available records.',
    );
    expect(result.card).toBe(result.notice);
    expect(result.summary).toBe(result.notice);
  });
});
