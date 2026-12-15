import { describe, expect, it } from 'vitest';
import type { EvaluationCaseResult } from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';

// Unit inputs describe hypothetical completed scores, not recorded review outcomes.
const empty: EvaluationCaseResult = {
  caseId: 'clean-unblocked',
  caseDigest: 'a'.repeat(64),
  headDigest: 'b'.repeat(64),
  resultDigest: 'c'.repeat(64),
  status: 'completed',
  truePositives: 0,
  falsePositives: 0,
  falseNegatives: 0,
  blockingTruePositives: 0,
  blockingFalsePositives: 0,
  expectedFindings: 0,
  actualFindings: 0,
  clean: true,
  falseBlock: false,
  inlineComments: 0,
  elapsedMs: 1,
  inputTokens: 0,
  outputTokens: 0,
};

describe('false-block aggregate denominator', () => {
  it('counts only clean cases in a mixed set', () => {
    const blocked: EvaluationCaseResult = {
      ...empty,
      caseId: 'clean-blocked',
      falsePositives: 1,
      blockingFalsePositives: 1,
      actualFindings: 1,
      falseBlock: true,
    };
    const positive: EvaluationCaseResult = {
      ...empty,
      caseId: 'labeled-positive',
      truePositives: 1,
      blockingTruePositives: 1,
      expectedFindings: 1,
      actualFindings: 1,
      clean: false,
    };
    const scores = [blocked, empty, positive];
    expect(new Set(scores.map((score) => score.caseId)).size).toBe(3);
    expect(aggregateEvaluationScores(scores)).toMatchObject({
      cleanCases: 2,
      falseBlocks: 1,
      falseBlockRate: 0.5,
    });
  });

  it('reports an undefined rate when no completed case is clean', () => {
    const labeled: EvaluationCaseResult = {
      caseId: 'non-clean-only',
      caseDigest: 'd'.repeat(64),
      headDigest: 'e'.repeat(64),
      resultDigest: 'f'.repeat(64),
      status: 'completed',
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
      blockingTruePositives: 0,
      blockingFalsePositives: 0,
      expectedFindings: 1,
      actualFindings: 1,
      clean: false,
      falseBlock: false,
      inlineComments: 0,
      elapsedMs: 1,
      inputTokens: 0,
      outputTokens: 0,
    };
    expect(aggregateEvaluationScores([labeled])).toMatchObject({
      cleanCases: 0,
      falseBlocks: 0,
      falseBlockRate: null,
    });
  });
});
