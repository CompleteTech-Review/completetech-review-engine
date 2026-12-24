import { describe, expect, it } from 'vitest';
import type { ReviewExecutionOutcome, ReviewExecutionReceipt } from '@ctr/db';
import { projectMockReviewReceipt } from '../src/mock-execution.js';

function receipt(outcome: ReviewExecutionOutcome): ReviewExecutionReceipt {
  return {
    runId: 'run-1',
    headSha: 'a'.repeat(40),
    inputDigest: 'input',
    configurationDigest: 'configuration',
    evidenceDigest: 'evidence',
    outcome,
    replayed: true,
  };
}

describe('persisted mock receipt projection', () => {
  it.each([
    ['failed', 'execution_failed'],
    ['cancelled', 'execution_cancelled'],
    ['timed_out', 'execution_timed_out'],
    ['incomplete', 'execution_incomplete'],
  ] as const)('projects %s as inconclusive', (status, reason) => {
    const result = projectMockReviewReceipt(
      'review-1',
      receipt({ status, decision: 'incomplete', result: null, publication: null, reason }),
    );
    expect(result).toEqual({
      reviewId: 'review-1',
      headSha: 'a'.repeat(40),
      status,
      decision: 'incomplete',
      reason,
      evidenceDigest: 'evidence',
      persistedRunId: 'run-1',
      replayed: true,
    });
  });

  it('does not promote a noncompleted receipt even if its decision is inconsistent', () => {
    const result = projectMockReviewReceipt(
      'review-1',
      receipt({ status: 'timed_out', decision: 'non_blocking', result: null, publication: null }),
    );
    expect(result).toMatchObject({
      status: 'timed_out',
      decision: 'incomplete',
      reason: 'execution_timed_out',
    });
  });

  it.each(['blocking', 'non_blocking', 'incomplete'] as const)(
    'preserves the completed evaluation decision %s',
    (decision) => {
      const result = projectMockReviewReceipt(
        'review-1',
        receipt({ status: 'completed', decision, result: {}, publication: {} }),
      );
      expect(result).toMatchObject({ status: 'completed', decision });
      expect(result.reason).toBeUndefined();
    },
  );
});
