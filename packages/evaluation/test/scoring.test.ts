import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { composeConsolidatedReview, runMockReview, type MockReviewResult } from '@ctr/review';
import {
  aggregateEvaluationScores,
  EvaluationScoreError,
  scoreEvaluationCase,
} from '../src/scoring.js';
import { evaluationHeadSha, type LoadedEvaluationCase } from '../src/corpus.js';

const hash = (value: string): string => createHash('sha256').update(value).digest('hex');
function caseFor(
  id: string,
  path: string,
  source: string,
  expected: LoadedEvaluationCase['expected'],
): LoadedEvaluationCase {
  return {
    id,
    path,
    headContent: source,
    repository: 'synthetic/synthetic-review-example',
    caseDigest: hash(`independently-authored:${id}`),
    baseDigest: hash('self-authored base'),
    headDigest: hash(source),
    diffDigest: hash(`self-authored change:${id}`),
    expected,
  };
}
const positive = caseFor('positive', 'src/evaluate.tsx', 'export const item = eval("7");\n', [
  {
    file: 'src/evaluate.tsx',
    severity: 'blocker',
    title: 'Avoid eval() on untrusted input',
    line: 1,
  },
]);
const clean = caseFor('clean', 'src/plain.tsx', 'export const item = 7;\n', []);
const advisory = caseFor('advisory', 'src/plain.ts', 'export const item = 7;\n', [
  { file: 'src/plain.ts', severity: 'medium', title: 'Changed source file has no adjacent test' },
]);
let positiveResult: MockReviewResult;
let cleanResult: MockReviewResult;
let advisoryResult: MockReviewResult;

async function review(input: LoadedEvaluationCase): Promise<MockReviewResult> {
  return runMockReview({
    tenantId: '00000000-0000-4000-8000-000000000001',
    repository: input.repository,
    pullRequestNumber: 1,
    headSha: evaluationHeadSha(input.headDigest),
    files: [{ path: input.path, content: input.headContent }],
  });
}
beforeAll(async () => {
  // These exercise the real existing pipeline; no fixture fabricates a successful result.
  positiveResult = await review(positive);
  cleanResult = await review(clean);
  advisoryResult = await review(advisory);
});

describe('exact expected-finding agreement', () => {
  it('scores an actual reproduced static blocker and retains metadata/digests only', () => {
    const publication = composeConsolidatedReview(positiveResult);
    const score = scoreEvaluationCase(positive, positiveResult, publication, 20);
    expect(score).toMatchObject({
      status: 'completed',
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
      blockingTruePositives: 1,
      blockingFalsePositives: 0,
      expectedFindings: 1,
      actualFindings: 1,
      clean: false,
      falseBlock: false,
      inlineComments: publication.review.comments.length,
      elapsedMs: 20,
    });
    expect(score.resultDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(score)).not.toContain('eval(');
    expect(JSON.stringify(score)).not.toContain(positiveResult.findings[0]!.title);
    expect(Object.isFrozen(score)).toBe(true);
  });

  it('requires exact title, severity and line presence rather than matching only the file', () => {
    const publication = composeConsolidatedReview(positiveResult);
    const expected = positive.expected[0]!;
    for (const changed of [
      { ...expected, title: 'Different issue at the same location' },
      { ...expected, severity: 'high' as const },
      { ...expected, line: 2 },
      { file: expected.file, severity: expected.severity, title: expected.title },
    ]) {
      expect(
        scoreEvaluationCase({ ...positive, expected: [changed] }, positiveResult, publication, 1),
      ).toMatchObject({
        truePositives: 0,
        falsePositives: 1,
        falseNegatives: 1,
        blockingTruePositives: 0,
        blockingFalsePositives: 1,
      });
    }
  });

  it('does not let duplicate actual findings inflate true positives', () => {
    const duplicate: MockReviewResult = {
      ...positiveResult,
      findings: [...positiveResult.findings, ...positiveResult.findings],
      decision: {
        ...positiveResult.decision,
        evaluations: [
          ...positiveResult.decision.evaluations,
          ...positiveResult.decision.evaluations,
        ],
      },
    };
    const score = scoreEvaluationCase(positive, duplicate, composeConsolidatedReview(duplicate), 2);
    expect(score).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 0,
      actualFindings: 2,
      blockingTruePositives: 1,
      blockingFalsePositives: 1,
    });
  });

  it('refuses duplicate expected identities rather than inflating the label count', () => {
    expect(() =>
      scoreEvaluationCase(
        { ...positive, expected: [positive.expected[0]!, positive.expected[0]!] },
        positiveResult,
        composeConsolidatedReview(positiveResult),
        1,
      ),
    ).toThrow(EvaluationScoreError);
  });

  it('measures false blocks only against a completed clean label', () => {
    const score = scoreEvaluationCase(
      { ...positive, expected: [] },
      positiveResult,
      composeConsolidatedReview(positiveResult),
      5,
    );
    expect(score).toMatchObject({
      clean: true,
      falseBlock: true,
      falsePositives: 1,
      blockingFalsePositives: 1,
    });
    const notes = scoreEvaluationCase(
      { ...advisory, expected: [] },
      advisoryResult,
      composeConsolidatedReview(advisoryResult),
      5,
    );
    expect(notes).toMatchObject({
      clean: true,
      falseBlock: false,
      falsePositives: 1,
      blockingFalsePositives: 0,
    });
  });

  it.each(['failed', 'incomplete', 'human_review', 'disputed'] as const)(
    'refuses %s workflows even if a result claims execution completed',
    (state) => {
      const incomplete: MockReviewResult = {
        ...cleanResult,
        workflowState: { ...cleanResult.workflowState, state },
      };
      expect(() =>
        scoreEvaluationCase(clean, incomplete, composeConsolidatedReview(incomplete), 1),
      ).toThrow(EvaluationScoreError);
    },
  );

  it('refuses mismatched head/repository/agent identities and missing decision evaluation', () => {
    const publication = composeConsolidatedReview(positiveResult);
    for (const result of [
      { ...positiveResult, headSha: 'f'.repeat(40) },
      { ...positiveResult, repository: 'another/repository' },
      {
        ...positiveResult,
        execution: {
          ...positiveResult.execution,
          agent: { key: 'another-agent', version: '1.0.0' },
        },
      },
      { ...positiveResult, decision: { ...positiveResult.decision, evaluations: [] } },
    ])
      expect(() => scoreEvaluationCase(positive, result, publication, 1)).toThrow(
        EvaluationScoreError,
      );
  });

  it('requires actual matching composer summary and dry-run output', () => {
    const publication = composeConsolidatedReview(positiveResult);
    const bad = {
      ...publication,
      summary: { ...publication.summary, completion: 'incomplete' as const },
    };
    expect(() => scoreEvaluationCase(positive, positiveResult, bad, 1)).toThrow(
      EvaluationScoreError,
    );
    expect(() =>
      scoreEvaluationCase(
        positive,
        positiveResult,
        { ...publication, review: { ...publication.review, commit_id: 'f'.repeat(40) } },
        1,
      ),
    ).toThrow(EvaluationScoreError);
    expect(() =>
      scoreEvaluationCase(
        positive,
        positiveResult,
        {
          ...publication,
          summary: {
            ...publication.summary,
            findings: { ...publication.summary.findings, total: 0 },
          },
        },
        1,
      ),
    ).toThrow(EvaluationScoreError);
  });

  it.each([-1, Infinity, NaN, 120001])('rejects invalid elapsed observation %s', (elapsed) => {
    expect(() =>
      scoreEvaluationCase(clean, cleanResult, composeConsolidatedReview(cleanResult), elapsed),
    ).toThrow(EvaluationScoreError);
  });

  it('does not invoke caller accessors while digesting result objects', () => {
    let calls = 0;
    const object = { ...positiveResult };
    Object.defineProperty(object, 'headSha', {
      enumerable: true,
      get: () => {
        calls++;
        return positiveResult.headSha;
      },
    });
    expect(() =>
      scoreEvaluationCase(positive, object, composeConsolidatedReview(positiveResult), 1),
    ).toThrow(EvaluationScoreError);
    expect(calls).toBe(0);
  });
});

describe('completed-only aggregate metrics', () => {
  it('counts blocking and nonblocking clean workflow outcomes in the same denominator', () => {
    const blocked = scoreEvaluationCase(
      { ...positive, expected: [] },
      positiveResult,
      composeConsolidatedReview(positiveResult),
      1,
    );
    const unblocked = scoreEvaluationCase(
      clean,
      cleanResult,
      composeConsolidatedReview(cleanResult),
      1,
    );
    expect(aggregateEvaluationScores([blocked, unblocked])).toMatchObject({
      cleanCases: 2,
      falseBlocks: 1,
      falseBlockRate: 0.5,
    });
    expect(() => aggregateEvaluationScores([blocked, { ...unblocked, status: 'not_run' }])).toThrow(
      EvaluationScoreError,
    );
  });

  it('reports literal observed counts, null undefined ratios and unmeasured cost', () => {
    const score = scoreEvaluationCase(
      clean,
      cleanResult,
      composeConsolidatedReview(cleanResult),
      12,
    );
    expect(aggregateEvaluationScores([score])).toEqual({
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 0,
      precision: null,
      recall: null,
      blockingTruePositives: 0,
      blockingFalsePositives: 0,
      blockingPrecision: null,
      cleanCases: 1,
      falseBlocks: 0,
      falseBlockRate: 0,
      inlineCommentsPerPr: 0,
      meanLatencyMs: 12,
      inputTokens: score.inputTokens,
      outputTokens: score.outputTokens,
      cost: null,
      costStatus: 'not_measured',
    });
  });

  it('weights counts over cases rather than averaging per-case precision', () => {
    const a = scoreEvaluationCase(
      positive,
      positiveResult,
      composeConsolidatedReview(positiveResult),
      20,
    );
    const b = scoreEvaluationCase(
      { ...advisory, expected: [] },
      advisoryResult,
      composeConsolidatedReview(advisoryResult),
      40,
    );
    const c = scoreEvaluationCase(clean, cleanResult, composeConsolidatedReview(cleanResult), 60);
    expect(aggregateEvaluationScores([a, b, c])).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 0,
      precision: 0.5,
      recall: 1,
      blockingPrecision: 1,
      cleanCases: 2,
      falseBlocks: 0,
      falseBlockRate: 0,
      inlineCommentsPerPr: a.inlineComments / 3,
      meanLatencyMs: 40,
    });
  });

  it('rejects empty, incomplete, inconsistent and invalid numeric samples', () => {
    const score = scoreEvaluationCase(
      clean,
      cleanResult,
      composeConsolidatedReview(cleanResult),
      1,
    );
    for (const result of [
      { ...score, status: 'not_run' as const },
      { ...score, truePositives: 1 },
      { ...score, truePositives: NaN },
      { ...score, elapsedMs: Infinity },
      { ...score, falseBlock: true, clean: false },
    ])
      expect(() => aggregateEvaluationScores([result])).toThrow(EvaluationScoreError);
    expect(() => aggregateEvaluationScores([])).toThrow(EvaluationScoreError);
    expect(() => aggregateEvaluationScores([score, score])).toThrow(EvaluationScoreError);
  });
});
