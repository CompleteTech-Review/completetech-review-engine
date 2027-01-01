import { describe, expect, it } from 'vitest';
import type { EvaluationCaseResult } from '@ctr/db';
import { aggregateEvaluationScores, EvaluationScoreError } from '../src/scoring.js';

function result(caseId: string, values: Partial<EvaluationCaseResult> = {}): EvaluationCaseResult {
  return {
    caseId,
    caseDigest: 'a'.repeat(64),
    headDigest: 'b'.repeat(64),
    resultDigest: 'c'.repeat(64),
    status: 'completed',
    truePositives: 2,
    falsePositives: 1,
    falseNegatives: 1,
    blockingTruePositives: 1,
    blockingFalsePositives: 1,
    expectedFindings: 3,
    actualFindings: 3,
    clean: false,
    falseBlock: false,
    inlineComments: 2,
    elapsedMs: 10.5,
    inputTokens: 100,
    outputTokens: 50,
    ...values,
  };
}

describe('aggregateEvaluationScores input consistency', () => {
  it('calculates each metric from the field values it validated', () => {
    let reads = 0;
    const changing = result('changing');
    Object.defineProperty(changing, 'truePositives', {
      get: () => (reads++ === 0 ? 2 : 20),
      enumerable: true,
    });
    const clean = result('clean', {
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 0,
      blockingTruePositives: 0,
      blockingFalsePositives: 0,
      expectedFindings: 0,
      actualFindings: 0,
      clean: true,
      falseBlock: true,
      inlineComments: 0,
      elapsedMs: 5.5,
      inputTokens: 3,
      outputTokens: 4,
    });

    expect(aggregateEvaluationScores([changing, clean])).toMatchObject({
      truePositives: 2,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 2 / 3,
      recall: 2 / 3,
      cleanCases: 1,
      falseBlocks: 1,
      falseBlockRate: 1,
      inlineCommentsPerPr: 1,
      meanLatencyMs: 8,
      inputTokens: 103,
      outputTokens: 54,
      cost: null,
      costStatus: 'not_measured',
    });
    expect(reads).toBe(1);
  });

  it('rejects sparse arrays, repeated identities, and invalid final cases', () => {
    const sparse = new Array<EvaluationCaseResult>(3);
    sparse[0] = result('first');
    sparse[2] = result('last');
    expect(() => aggregateEvaluationScores(sparse)).toThrow(EvaluationScoreError);
    expect(() => aggregateEvaluationScores([result('same'), result('same')])).toThrow(
      EvaluationScoreError,
    );
    expect(() =>
      aggregateEvaluationScores([result('valid'), result('invalid', { falseBlock: true })]),
    ).toThrow(EvaluationScoreError);
  });

  it('uses the bounded collection membership captured for the aggregation', () => {
    const first = result('first');
    const second = result('second');
    const rows = [first, second] as EvaluationCaseResult[];
    Object.defineProperty(first, 'caseId', {
      get: () => {
        rows[1] = result('replacement', {
          truePositives: 0,
          falsePositives: 0,
          falseNegatives: 0,
          blockingTruePositives: 0,
          blockingFalsePositives: 0,
          expectedFindings: 0,
          actualFindings: 0,
          clean: true,
          inlineComments: 0,
        });
        rows.push(result('late'));
        return 'first';
      },
    });
    // The array length is bounded at entry, and a replaced slot is copied when visited.
    expect(aggregateEvaluationScores(rows)).toMatchObject({
      truePositives: 2,
      falsePositives: 1,
      cleanCases: 1,
      inputTokens: 200,
    });
  });

  it('matches independent sums for mixed clean and seeded batches in multiple orders', () => {
    const rows = [
      result('seed-a', { elapsedMs: 3.25, inputTokens: 8, outputTokens: 2 }),
      result('clean-a', {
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
        elapsedMs: 7.75,
        inputTokens: 5,
        outputTokens: 9,
      }),
      result('seed-b', {
        truePositives: 1,
        falsePositives: 2,
        falseNegatives: 0,
        blockingTruePositives: 1,
        blockingFalsePositives: 1,
        expectedFindings: 1,
        actualFindings: 3,
        inlineComments: 3,
        elapsedMs: 11,
        inputTokens: 13,
        outputTokens: 21,
      }),
    ];
    const expected = {
      truePositives: 3,
      falsePositives: 3,
      falseNegatives: 1,
      blockingTruePositives: 2,
      blockingFalsePositives: 2,
      cleanCases: 1,
      falseBlocks: 0,
      inlineCommentsPerPr: 5 / 3,
      meanLatencyMs: 22 / 3,
      inputTokens: 26,
      outputTokens: 32,
    };
    for (const ordered of [rows, [...rows].reverse(), [rows[1]!, rows[2]!, rows[0]!]]) {
      expect(aggregateEvaluationScores(ordered)).toMatchObject(expected);
    }
  });
});
