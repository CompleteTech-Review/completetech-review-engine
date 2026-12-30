import { beforeEach, describe, expect, it, vi } from 'vitest';

const { loadCorpus, runReview, readiness } = vi.hoisted(() => ({
  loadCorpus: vi.fn(),
  runReview: vi.fn(),
  readiness: vi.fn(),
}));

vi.mock('../src/corpus.js', () => ({
  evaluationHeadSha: () => 'head-sha',
  loadEvaluationCorpus: loadCorpus,
}));
vi.mock('@ctr/review', () => ({
  composeConsolidatedReview: () => ({}),
  runMockReview: runReview,
}));
vi.mock('../src/scoring.js', () => ({
  aggregateEvaluationScores: () => ({}),
  scoreEvaluationCase: () => ({}),
}));
vi.mock('../src/readiness-runtime.js', () => ({ evaluateReadinessCorpus: readiness }));

import { EngineSmokeError, runEngineSmoke } from '../src/engine-smoke.js';

const item = {
  repository: 'synthetic/synthetic-review-example',
  headDigest: 'digest',
  path: 'src/example.ts',
  headContent: 'example',
};

function clock(values: number[]): () => number {
  return () => {
    const value = values.shift();
    if (value === undefined) throw new Error('Clock exhausted');
    return value;
  };
}

describe('engine smoke budget checkpoints', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    loadCorpus.mockResolvedValue({ cases: [item, item] });
    runReview.mockResolvedValue({});
    readiness.mockResolvedValue({
      cases: Array.from({ length: 1 }, () => ({ policyTestcaseStatus: 'matched' })),
      policyFloor: { totalCases: 1, status: 'passed' },
    });
  });

  it('stops after loading a corpus that consumed the budget', async () => {
    await expect(runEngineSmoke({ budgetMs: 10, clock: clock([0, 0, 11]) })).rejects.toMatchObject({
      reason: 'budget_exceeded',
    });
    expect(loadCorpus).toHaveBeenCalledTimes(1);
    expect(runReview).not.toHaveBeenCalled();
    expect(readiness).not.toHaveBeenCalled();
  });

  it('does not start another case after an execution crosses the budget', async () => {
    await expect(
      runEngineSmoke({ budgetMs: 10, clock: clock([0, 0, 0, 0, 11]) }),
    ).rejects.toMatchObject({ reason: 'budget_exceeded' });
    expect(loadCorpus).toHaveBeenCalledTimes(1);
    expect(runReview).toHaveBeenCalledTimes(1);
    expect(readiness).not.toHaveBeenCalled();
  });

  it('checks the budget before readiness starts', async () => {
    // start, two loads with before/after checks, four cases with before/after checks,
    // then pre-readiness
    await expect(
      runEngineSmoke({
        budgetMs: 10,
        clock: clock([...Array(13).fill(0), 11]),
      }),
    ).rejects.toMatchObject({ reason: 'budget_exceeded' });
    expect(loadCorpus).toHaveBeenCalledTimes(2);
    expect(runReview).toHaveBeenCalledTimes(4);
    expect(readiness).not.toHaveBeenCalled();
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, -1])(
    'rejects invalid or decreasing clock sample %s',
    async (sample) => {
      await expect(
        runEngineSmoke({ budgetMs: 10, clock: clock([0, sample]) }),
      ).rejects.toBeInstanceOf(EngineSmokeError);
      expect(runReview).not.toHaveBeenCalled();
      expect(readiness).not.toHaveBeenCalled();
    },
  );
});
