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

describe('JourneyWise trace attempt assessment', () => {
  it('keeps evidence on a failed attempt separate from a passing retry', () => {
    const result = assessJourneyTraceAttempts({
      scope,
      finding,
      complete: true,
      attempts: [
        attempt(),
        attempt({ attemptId: 'attempt-2', status: 'passed', findingId: undefined }),
      ],
      artifacts: [artifact(), artifact({ attemptId: 'attempt-2', evidenceRef: 'retry-trace' })],
    });

    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.assessments).toHaveLength(1);
    expect(result.assessments[0]?.attemptId).toBe('attempt-1');
    expect(result.assessments[0]?.evidenceRefs).toEqual(['trace-1']);
    expect(result.unmatchedEvidenceRefs).toEqual(['retry-trace']);
  });

  it('keeps the same test in separate trusted browser projects', () => {
    const result = assessJourneyTraceAttempts({
      scope,
      finding,
      complete: true,
      attempts: [attempt(), attempt({ project: 'webkit', attemptId: 'webkit-1' })],
      artifacts: [
        artifact({ project: 'webkit', attemptId: 'webkit-1', evidenceRef: 'webkit-trace' }),
      ],
    });

    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.assessments.map((item) => item.project)).toEqual(['webkit']);
    expect(result.unmatchedEvidenceRefs).toEqual([]);
  });

  it('deduplicates trace references within the chosen attempt', () => {
    const result = assessJourneyTraceAttempts({
      scope,
      finding,
      complete: true,
      attempts: [attempt()],
      artifacts: [artifact(), artifact()],
    });
    expect(result.assessments[0]?.evidenceRefs).toEqual(['trace-1']);
  });

  it('keeps stale screenshots and unlinked artifacts informational', () => {
    const result = assessJourneyTraceAttempts({
      scope,
      finding,
      complete: false,
      attempts: [attempt()],
      artifacts: [
        artifact({
          kind: 'screenshot',
          outcome: 'observed',
          headSha: 'b'.repeat(40),
          evidenceRef: 'stale-shot',
        }),
        artifact({ attemptId: 'unknown-attempt', evidenceRef: 'orphan-trace' }),
      ],
    });
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.notice).toContain('incomplete');
    expect(result.unmatchedEvidenceRefs).toEqual(['stale-shot', 'orphan-trace']);
  });

  it('assesses one explicitly linked attested failure', () => {
    const result = assessJourneyTraceAttempts({
      scope,
      finding,
      complete: true,
      attempts: [attempt()],
      artifacts: [artifact({ outcome: 'runtime_verified' })],
    });
    expect(result.evidenceLevel).toBe('runtime_verified');
    expect(result.assessments[0]?.notice).toBe('Matching CI evidence was available.');
  });

  it('does not promote a failed attempt without explicit finding linkage', () => {
    const result = assessJourneyTraceAttempts({
      scope,
      finding,
      complete: true,
      attempts: [attempt({ findingId: undefined })],
      artifacts: [artifact()],
    });
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.assessments).toEqual([]);
    expect(result.unmatchedEvidenceRefs).toEqual(['trace-1']);
  });
  it('reports unmatched evidence and attempt-only collections accurately', () => {
    for (const complete of [true, false]) {
      for (const artifacts of [[artifact({ findingId: undefined })], []]) {
        const result = assessJourneyTraceAttempts({
          scope,
          finding,
          complete,
          attempts: [attempt({ findingId: undefined })],
          artifacts,
        });
        expect(result.notice).toBe(
          complete
            ? 'CI evidence was available, but none matched this finding.'
            : 'The CI evidence snapshot is incomplete; no match was found in the available records.',
        );
        expect(result.card).toBe(result.notice);
        expect(result.summary).toBe(result.notice);
      }
    }
    expect(
      assessJourneyTraceAttempts({ scope, finding, complete: true, attempts: [], artifacts: [] })
        .notice,
    ).toBe('No CI evidence was available.');
  });

  it('rejects conflicting observations regardless of their order', () => {
    for (const other of [attempt({ status: 'passed' }), attempt({ findingId: undefined })]) {
      for (const attempts of [
        [attempt(), other],
        [other, attempt()],
      ]) {
        const result = assessJourneyTraceAttempts({
          scope,
          finding,
          complete: true,
          attempts,
          artifacts: [artifact()],
        });
        expect(result.evidenceLevel).toBe('model_inferred');
        expect(result.unmatchedEvidenceRefs).toEqual(['trace-1']);
      }
    }
  });
});
