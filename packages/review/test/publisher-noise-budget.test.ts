import { resolvePolicy, type Finding, type PolicyDocument } from '@ctr/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { runMockReview } from '../src/pipeline.js';
import { applyNoiseBudget } from '../src/publisher.js';
import type { MockReviewResult } from '../src/types.js';
import { syntheticDiffContext } from './support/synthetic-diff-context.js';

const headSha = 'a'.repeat(40);
const file = 'src/labels.ts';
let base: MockReviewResult;

beforeAll(async () => {
  base = await runMockReview({
    tenantId: 'synthetic-tenant',
    repository: 'synthetic/repo',
    pullRequestNumber: 1,
    headSha,
    files: [{ path: file, content: 'export const count = 1;\n' }],
  });
});

function finding(id: string, overrides: Partial<Finding> = {}): Finding {
  return {
    id,
    fingerprint: id,
    agentId: base.execution.agent.key,
    title: 'Synthetic finding',
    body: 'A finding used to exercise the inline comment budget.',
    severity: 'high',
    evidenceLevel: 'static_tool',
    confidence: 0.7,
    file,
    line: 1,
    status: 'open',
    headSha,
    ...overrides,
  };
}

function requestPolicy(values: Partial<PolicyDocument>) {
  return resolvePolicy([{ scope: 'request', version: 'synthetic-budget', values }]);
}

function budgetFindings(findings: readonly Finding[], policy = base.policy) {
  const result = { ...base, findings, policy };
  return applyNoiseBudget(result, syntheticDiffContext(result));
}

describe('applyNoiseBudget', () => {
  it.each([
    {
      name: 'default',
      policy: resolvePolicy([]),
      atFloor: { severity: 'high', evidenceLevel: 'static_tool', confidence: 0.7 },
      lowerSeverity: 'medium',
      lowerEvidence: 'model_inferred',
    },
    {
      name: 'stricter request',
      policy: requestPolicy({
        minimumSeverity: 'blocker',
        minimumEvidenceLevel: 'test_reproduced',
        minimumConfidence: 0.75,
      }),
      atFloor: { severity: 'blocker', evidenceLevel: 'test_reproduced', confidence: 0.75 },
      lowerSeverity: 'high',
      lowerEvidence: 'static_tool',
    },
  ] as const)(
    'includes equality at the $name floors and rejects each lower value',
    ({ policy, atFloor, lowerSeverity, lowerEvidence }) => {
      // Adjacent confidence values between 0.5 and 1 are this far apart.
      const confidenceStep = Number.EPSILON / 2;
      const { budget } = budgetFindings(
        [
          finding('below-severity', { ...atFloor, severity: lowerSeverity }),
          finding('at-floors', atFloor),
          finding('below-evidence', { ...atFloor, evidenceLevel: lowerEvidence }),
          finding('below-confidence', {
            ...atFloor,
            confidence: atFloor.confidence - confidenceStep,
          }),
          finding('above-confidence', {
            ...atFloor,
            confidence: atFloor.confidence + confidenceStep,
          }),
        ],
        policy,
      );

      expect(budget.inlineFindingIds).toEqual(['above-confidence', 'at-floors']);
      expect(budget.summaryFindingIds).toEqual([
        'below-severity',
        'below-evidence',
        'below-confidence',
      ]);
    },
  );

  it('ranks by severity, then confidence, then ID at the cutoff across input orders', () => {
    const input = [
      finding('a', { severity: 'blocker', confidence: 0.8, evidenceLevel: 'runtime_verified' }),
      finding('0', { confidence: 1 }),
      finding('B', { severity: 'blocker', confidence: 0.8 }),
      finding('z', { severity: 'blocker', confidence: 0.9 }),
    ];
    const policy = requestPolicy({ maxInlineComments: 2 });
    for (const [findings, summaryFindingIds] of [
      [input, ['a', '0']],
      [input.toReversed(), ['0', 'a']],
    ] as const) {
      expect(budgetFindings(findings, policy).budget).toEqual({
        maxInlineComments: 2,
        evaluated: 4,
        inlineFindingIds: ['z', 'B'],
        summaryFindingIds,
      });
    }
  });

  it('keeps the tenth eligible finding inline and the eleventh in the summary by default', () => {
    const ordered = Array.from({ length: 11 }, (_, index) =>
      finding('candidate-' + String(index + 1).padStart(2, '0')),
    );
    const { budget } = budgetFindings(ordered.toReversed());

    expect(budget).toEqual({
      maxInlineComments: 10,
      evaluated: 11,
      inlineFindingIds: ordered.slice(0, 10).map(({ id }) => id),
      summaryFindingIds: ['candidate-11'],
    });
  });

  it('breaks identical ranks and IDs by input occurrence and keeps the other in the summary', () => {
    const duplicateA = finding('duplicate', { line: 2 });
    const duplicateB = finding('duplicate', { line: 1 });
    const policy = requestPolicy({ maxInlineComments: 1 });
    for (const [first, second] of [
      [duplicateA, duplicateB],
      [duplicateB, duplicateA],
    ] as const) {
      const { inline, summary, budget } = budgetFindings([first, second], policy);

      expect(inline.map(({ comment }) => comment.line)).toEqual([first.line]);
      expect(summary).toEqual([second]);
      expect(budget.inlineFindingIds).toEqual(['duplicate']);
      expect(budget.summaryFindingIds).toEqual(['duplicate']);
    }
  });
});
