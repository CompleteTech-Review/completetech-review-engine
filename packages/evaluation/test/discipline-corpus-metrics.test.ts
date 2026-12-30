import { describe, expect, it } from 'vitest';
import { disciplineCorpusMetrics } from '../src/discipline-corpus-metrics.js';
import type { EvaluationCaseResult } from '@ctr/db';

const corpus = { id: 'synthetic-review', revision: 'v1', digest: 'a'.repeat(64) };

function result(caseId: string, values: Partial<EvaluationCaseResult> = {}): EvaluationCaseResult {
  const truePositives = values.truePositives ?? 1;
  const falsePositives = values.falsePositives ?? 0;
  const falseNegatives = values.falseNegatives ?? 0;
  const expectedFindings = truePositives + falseNegatives;
  return {
    caseId,
    caseDigest: 'b'.repeat(64),
    headDigest: 'c'.repeat(64),
    resultDigest: 'd'.repeat(64),
    status: 'completed',
    truePositives,
    falsePositives,
    falseNegatives,
    blockingTruePositives: truePositives,
    blockingFalsePositives: 0,
    expectedFindings,
    actualFindings: truePositives + falsePositives,
    clean: expectedFindings === 0,
    falseBlock: false,
    inlineComments: 0,
    elapsedMs: 1,
    inputTokens: 0,
    outputTokens: 0,
    ...values,
  };
}

describe('discipline corpus metrics', () => {
  it('groups by trusted membership before aggregating, including clean false blocks', () => {
    const results = [
      result('api-a', { truePositives: 1, falsePositives: 1, falseNegatives: 1 }),
      result('api-b', { truePositives: 1 }),
      result('web-a', { truePositives: 0, falsePositives: 0, falseNegatives: 1 }),
      result('web-b', {
        truePositives: 0,
        falsePositives: 1,
        falseNegatives: 0,
        expectedFindings: 0,
        actualFindings: 1,
        clean: true,
        falseBlock: false,
      }),
      result('web-c', {
        truePositives: 0,
        falsePositives: 0,
        falseNegatives: 0,
        expectedFindings: 0,
        actualFindings: 0,
        clean: true,
        falseBlock: true,
      }),
    ];
    const report = disciplineCorpusMetrics({
      corpus,
      assignments: [
        { caseId: 'api-a', discipline: 'api' },
        { caseId: 'api-b', discipline: 'api' },
        { caseId: 'web-a', discipline: 'web' },
        { caseId: 'web-b', discipline: 'web' },
        { caseId: 'web-c', discipline: 'web' },
      ],
      results,
    });

    expect(report).toEqual({
      version: 1,
      corpus,
      disciplines: [
        {
          discipline: 'api',
          caseCount: 2,
          metrics: expect.objectContaining({
            truePositives: 2,
            falsePositives: 1,
            falseNegatives: 1,
            precision: 2 / 3,
            recall: 2 / 3,
            cleanCases: 0,
            falseBlocks: 0,
            falseBlockRate: null,
          }),
        },
        {
          discipline: 'web',
          caseCount: 3,
          metrics: expect.objectContaining({
            truePositives: 0,
            falsePositives: 1,
            falseNegatives: 1,
            precision: 0,
            recall: 0,
            cleanCases: 2,
            falseBlocks: 1,
            falseBlockRate: 0.5,
          }),
        },
      ],
    });
  });

  it('returns null precision and recall when their denominators are undefined', () => {
    const clean = result('clean', {
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 0,
      expectedFindings: 0,
      actualFindings: 0,
      clean: true,
    });
    const report = disciplineCorpusMetrics({
      corpus,
      assignments: [{ caseId: 'clean', discipline: 'empty' }],
      results: [clean],
    });
    expect(report.disciplines[0]!.metrics).toMatchObject({
      precision: null,
      recall: null,
      falseBlockRate: 0,
    });
  });

  it.each([
    [
      'duplicate assignment',
      [
        { caseId: 'a', discipline: 'x' },
        { caseId: 'a', discipline: 'y' },
      ],
      [result('a')],
    ],
    [
      'unknown assignment',
      [
        { caseId: 'a', discipline: 'x' },
        { caseId: 'unknown', discipline: 'x' },
      ],
      [result('a')],
    ],
    ['missing assignment', [{ caseId: 'a', discipline: 'x' }], [result('a'), result('b')]],
    [
      'duplicate result',
      [
        { caseId: 'a', discipline: 'x' },
        { caseId: 'b', discipline: 'x' },
      ],
      [result('a'), result('a')],
    ],
  ])('rejects %s', (_name, assignments, results) => {
    expect(() =>
      disciplineCorpusMetrics({ corpus, assignments, results } as Parameters<
        typeof disciplineCorpusMetrics
      >[0]),
    ).toThrow();
  });
});
