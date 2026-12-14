import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadEvaluationCorpus } from '../src/corpus.js';
import { composeConsolidatedReview, runMockReview } from '@ctr/review';
import { evaluationHeadSha } from '../src/corpus.js';
import { scoreEvaluationCase } from '../src/scoring.js';

describe('behavioral intake', () => {
  it('admits the pinned offline case and counts an absent finding', async () => {
    const root = resolve(import.meta.dirname, '../../../fixtures/evaluation/behavioral-v1');
    const corpus = await loadEvaluationCorpus(root, 'manifest.json');
    expect(corpus.cases).toHaveLength(1);
    expect(corpus.cases[0]!.expected).toEqual([
      { file: 'src/start.ts', severity: 'high', title: 'Preserve deferred loading', line: 2 },
    ]);
    const input = corpus.cases[0]!;
    const result = await runMockReview({
      tenantId: '00000000-0000-4000-8000-000000000001',
      repository: input.repository,
      pullRequestNumber: 1,
      headSha: evaluationHeadSha(input.headDigest),
      files: [{ path: input.path, content: input.headContent }],
    });
    expect(
      scoreEvaluationCase(input, result, composeConsolidatedReview(result), 1).falseNegatives,
    ).toBe(1);
  });
});
