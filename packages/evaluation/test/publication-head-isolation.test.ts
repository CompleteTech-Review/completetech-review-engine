import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { composeConsolidatedReview, runMockReview } from '@ctr/review';
import { evaluationHeadSha, type LoadedEvaluationCase } from '../src/corpus.js';
import { EvaluationScoreError, scoreEvaluationCase } from '../src/scoring.js';

const digest = (value: string): string => createHash('sha256').update(value).digest('hex');

function caseFor(id: string, source: string): LoadedEvaluationCase {
  return {
    id,
    path: 'src/example.ts',
    headContent: source,
    repository: 'synthetic/synthetic-review-example',
    caseDigest: digest(`case:${id}`),
    baseDigest: digest('base'),
    headDigest: digest(source),
    diffDigest: digest(`diff:${id}`),
    expected: [],
  };
}

describe('evaluation publication head isolation', () => {
  it('rejects an intact older publication for the current result', async () => {
    const older = caseFor('older', 'export const value = 1;\n');
    const current = caseFor('current', 'export const value = 2;\n');
    const run = (input: LoadedEvaluationCase) =>
      runMockReview({
        tenantId: '00000000-0000-4000-8000-000000000001',
        repository: input.repository,
        pullRequestNumber: 1,
        headSha: evaluationHeadSha(input.headDigest),
        files: [{ path: input.path, content: input.headContent }],
      });
    const olderResult = await run(older);
    const currentResult = await run(current);
    const olderPublication = composeConsolidatedReview(olderResult);
    const currentPublication = composeConsolidatedReview(currentResult);

    expect(olderResult.headSha).not.toBe(currentResult.headSha);
    expect(olderPublication.review.commit_id).toBe(olderResult.headSha);
    expect(currentPublication.review.commit_id).toBe(currentResult.headSha);
    expect(scoreEvaluationCase(older, olderResult, olderPublication, 1).status).toBe('completed');
    expect(() => scoreEvaluationCase(current, currentResult, olderPublication, 1)).toThrow(
      EvaluationScoreError,
    );
    expect(scoreEvaluationCase(current, currentResult, currentPublication, 1).status).toBe(
      'completed',
    );
  });
});
