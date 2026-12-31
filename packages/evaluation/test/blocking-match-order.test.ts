import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { composeConsolidatedReview, runMockReview, type MockReviewResult } from '@ctr/review';
import type { Finding } from '@ctr/core';
import {
  aggregateEvaluationScores,
  EvaluationScoreError,
  scoreEvaluationCase,
} from '../src/scoring.js';
import { evaluationHeadSha, type LoadedEvaluationCase } from '../src/corpus.js';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const input: LoadedEvaluationCase = {
  id: 'blocking-match-order',
  path: 'src/sample.ts',
  headContent: 'export const value = eval("input");\n',
  repository: 'synthetic/synthetic-review-example',
  caseDigest: hash('blocking-match-order-case'),
  baseDigest: hash('blocking-match-order-base'),
  headDigest: hash('blocking-match-order-head'),
  diffDigest: hash('blocking-match-order-diff'),
  expected: [
    {
      file: 'src/sample.ts',
      severity: 'blocker',
      title: 'Avoid eval() on untrusted input',
      line: 1,
    },
  ],
};
const cleanInput: LoadedEvaluationCase = {
  ...input,
  id: 'blocking-match-order-clean',
  path: 'src/clean.ts',
  headContent: 'export const value = 1;\n',
  headDigest: hash('blocking-match-order-clean-head'),
  caseDigest: hash('blocking-match-order-clean-case'),
  diffDigest: hash('blocking-match-order-clean-diff'),
  expected: [],
};
let result: MockReviewResult;
let cleanResult: MockReviewResult;

async function run(inputCase: LoadedEvaluationCase): Promise<MockReviewResult> {
  return runMockReview({
    tenantId: '00000000-0000-4000-8000-000000000001',
    repository: inputCase.repository,
    pullRequestNumber: 1,
    headSha: evaluationHeadSha(inputCase.headDigest),
    files: [{ path: inputCase.path, content: inputCase.headContent }],
  });
}

beforeAll(async () => {
  result = await run(input);
  cleanResult = await run(cleanInput);
});

function finding(id: string, title = input.expected[0]!.title): Finding {
  return { ...result.findings[0]!, id, title };
}

function withFindings(
  findings: readonly Finding[],
  decisions: readonly boolean[],
  reverseEvaluations = false,
): MockReviewResult {
  const original = result.decision.evaluations[0]!;
  return {
    ...result,
    findings: [...findings],
    decision: {
      ...result.decision,
      evaluations: (reverseEvaluations ? [...findings].reverse() : [...findings]).map((item) => ({
        ...original,
        findingId: item.id,
        blocking: decisions[findings.indexOf(item)]!,
      })),
    },
  };
}

function score(
  findings: readonly Finding[],
  decisions: readonly boolean[],
  expected = input.expected,
  reverseEvaluations = false,
) {
  const candidate = withFindings(findings, decisions, reverseEvaluations);
  return scoreEvaluationCase(
    { ...input, expected },
    candidate,
    composeConsolidatedReview(candidate),
    1,
  );
}

describe('blocking precision matching order', () => {
  it('rejects a matched duplicate group with mixed blocking decisions in either permutation', () => {
    const a = finding('finding-match-a');
    const b = finding('finding-match-b');
    expect(() => score([a, b], [true, false])).toThrow(EvaluationScoreError);
    expect(() => score([b, a], [false, true], input.expected, true)).toThrow(EvaluationScoreError);
  });

  it('keeps one-to-one counts for repeated exact findings with identical decisions', () => {
    const counted = score([finding('finding-repeat-a'), finding('finding-repeat-b')], [true, true]);
    expect(counted).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 0,
      blockingTruePositives: 1,
      blockingFalsePositives: 1,
    });
  });

  it('does not reject unmatched duplicate labels even when their blocking decisions differ', () => {
    const duplicate = [
      finding('finding-unmatched-a', 'Different unmatched label'),
      finding('finding-unmatched-b', 'Different unmatched label'),
    ];
    expect(score(duplicate, [true, false])).toMatchObject({
      truePositives: 0,
      falsePositives: 2,
      falseNegatives: 1,
      blockingTruePositives: 0,
      blockingFalsePositives: 1,
    });
  });

  it('keeps blocking decisions independent across multiple exact labels', () => {
    const second = { ...input.expected[0]!, title: 'Second independent label' };
    const counted = score(
      [
        finding('finding-first-a'),
        finding('finding-first-b'),
        finding('finding-second-a', second.title),
        finding('finding-second-b', second.title),
      ],
      [true, true, false, false],
      [...input.expected, second],
    );
    expect(counted).toMatchObject({
      truePositives: 2,
      falsePositives: 2,
      falseNegatives: 0,
      blockingTruePositives: 1,
      blockingFalsePositives: 1,
    });
  });

  it('does not treat mixed duplicate decisions on a clean label as a match ambiguity', () => {
    const candidate = withFindings(
      [finding('finding-clean-a'), finding('finding-clean-b')],
      [true, false],
    );
    expect(
      scoreEvaluationCase(
        { ...input, expected: [] },
        candidate,
        composeConsolidatedReview(candidate),
        1,
      ),
    ).toMatchObject({ clean: true, falseBlock: true, blockingFalsePositives: 1 });
  });

  it('does not expose partial aggregate metrics when an ambiguous case is rejected', () => {
    const controlCandidate = withFindings([finding('finding-control')], [true]);
    const control = scoreEvaluationCase(
      input,
      controlCandidate,
      composeConsolidatedReview(controlCandidate),
      1,
    );
    const accepted = [control];
    expect(() => {
      const ambiguous = withFindings(
        [finding('finding-ambiguous-a'), finding('finding-ambiguous-b')],
        [true, false],
      );
      accepted.push(scoreEvaluationCase(input, ambiguous, composeConsolidatedReview(ambiguous), 1));
    }).toThrow(EvaluationScoreError);
    expect(aggregateEvaluationScores(accepted)).toMatchObject({
      truePositives: 1,
      falsePositives: 0,
      blockingTruePositives: 1,
      blockingFalsePositives: 0,
    });
    const cleanControl = scoreEvaluationCase(
      cleanInput,
      cleanResult,
      composeConsolidatedReview(cleanResult),
      1,
    );
    expect(aggregateEvaluationScores([cleanControl])).toMatchObject({
      cleanCases: 1,
      falseBlocks: 0,
    });
  });
});
