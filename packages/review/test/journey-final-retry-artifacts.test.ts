import { describe, expect, it } from 'vitest';
import { assessJourneyFinalRetryArtifacts } from '../src/journey-final-retry-artifacts.js';

const scope = { installationId: 7, repositoryId: 11, headSha: 'a'.repeat(40) };
const finding = {
  id: 'checkout-friction',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
};
const attempt = (overrides: Record<string, unknown> = {}) => ({
  ...scope,
  project: 'chromium',
  testId: 'checkout',
  attemptId: 'attempt-1',
  attemptNumber: 1,
  attemptCount: 1,
  finalAttemptId: 'attempt-1',
  status: 'failed',
  findingId: finding.id,
  ...overrides,
});
const artifact = (overrides: Record<string, unknown> = {}) => ({
  ...attempt(),
  kind: 'trace',
  tier: 2,
  outcome: 'test_reproduced',
  evidenceRef: 'opaque://trace-final',
  ...overrides,
});
const assess = (
  attempts: unknown[],
  artifacts: unknown[],
  currentFinding: {
    id: string;
    headSha: string;
    evidenceLevel: 'model_inferred' | 'static_tool' | 'test_reproduced' | 'runtime_verified';
  } = finding,
) => assessJourneyFinalRetryArtifacts({ scope, finding: currentFinding, attempts, artifacts });

function retry(finalStatus: string) {
  return [
    attempt({ attemptId: 'first', attemptNumber: 1, attemptCount: 2, finalAttemptId: 'last' }),
    attempt({
      attemptId: 'last',
      attemptNumber: 2,
      attemptCount: 2,
      finalAttemptId: 'last',
      status: finalStatus,
    }),
  ];
}

describe('JourneyWise final retry artifact assessment', () => {
  it('does not reuse an earlier failed artifact after a passing final retry', () => {
    const result = assess(retry('passed'), [artifact({ attemptId: 'first' })]);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.evidenceRefs).toEqual([]);
    expect(result.unmatchedEvidenceRefs).toEqual(['opaque://trace-final']);
  });

  it('uses only the independently designated final failed attempt after a passing first attempt', () => {
    const attempts = retry('failed').map((item, index) =>
      index === 0 ? { ...item, status: 'passed' } : item,
    );
    const result = assess(attempts, [
      artifact({
        attemptId: 'first',
        status: 'passed',
        outcome: 'runtime_verified',
        evidenceRef: 'old',
      }),
      artifact({ attemptId: 'last', evidenceRef: 'final' }),
    ]);
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceRefs).toEqual(['final']);
    expect(result.unmatchedEvidenceRefs).toEqual(['old']);
  });

  it('keeps missing selected traces informational', () => {
    const result = assess(retry('failed'), []);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.notice).toMatch(/no CI evidence|none matched/i);
  });

  it('rejects duplicate selections, duplicate attempt identities, and inconsistent statuses', () => {
    expect(() =>
      assess(
        retry('failed').map((item) => ({ ...item, finalAttemptId: 'first' })),
        [],
      ),
    ).toThrow();
    expect(() => assess([attempt(), attempt()], [])).toThrow();
    expect(() => assess([attempt(), { ...attempt(), status: 'passed' }], [])).toThrow();
  });

  it('keeps equal test IDs in different projects independent and ignores delivery order', () => {
    const attempts = [
      ...retry('passed'),
      ...retry('failed').map((item) => ({ ...item, project: 'webkit' })),
    ];
    const artifacts = [
      artifact({ project: 'chromium', attemptId: 'first', evidenceRef: 'old' }),
      artifact({ project: 'webkit', attemptId: 'last', evidenceRef: 'webkit-final' }),
    ];
    const first = assess(attempts, artifacts);
    const shuffled = assess([...attempts].reverse(), [...artifacts].reverse());
    expect(first.evidenceRefs).toEqual(['webkit-final']);
    expect(shuffled.evidenceRefs).toEqual(first.evidenceRefs);
  });

  it('rejects stale repository, installation and reviewed-head scope', () => {
    for (const change of [{ installationId: 9 }, { repositoryId: 9 }, { headSha: 'b'.repeat(40) }])
      expect(() => assess([attempt(change)], [])).toThrow();
    expect(() => assess([attempt()], [], { ...finding, headSha: 'b'.repeat(40) })).toThrow();
  });

  it('preserves stronger existing finding evidence', () => {
    const result = assess([attempt()], [artifact()], {
      ...finding,
      evidenceLevel: 'runtime_verified',
    });
    expect(result.evidenceLevel).toBe('runtime_verified');
  });

  it('states when a complete collection has no selected artifact', () => {
    const result = assess([attempt()], []);
    expect(result.notice).toBe('CI evidence was available, but none matched this finding.');
    expect(result.card).toBe(result.notice);
    expect(result.summary).toBe(result.notice);
  });
});
