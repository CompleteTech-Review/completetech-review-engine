import { expect, it } from 'vitest';
import type { Finding } from '@ctr/core';
import { runMockReview } from '../src/pipeline.js';
import { projectPostedFingerprintHistory } from '../src/posted-fingerprint-history.js';
import type {
  PostedFingerprintReceiptBatch,
  PostedFingerprintReceiptObservation,
} from '../src/posted-fingerprint-history.js';
import { planReviewWithPostedFingerprints } from '../src/publisher.js';
import { syntheticDiffContext } from './support/synthetic-diff-context.js';

const fingerprintIdentity = {
  algorithm: 'ctr-finding/v2',
  anchorCodec: 'typescript-5.9.3/ast-v1',
};
const fingerprint = 'same-fingerprint-text';
const receiptId = 'local-receipt-1';

const scopes = [
  {
    tenantId: 'tenant-one',
    repository: 'sample/one',
    pullRequestNumber: 11,
  },
  {
    tenantId: 'tenant-two',
    repository: 'sample/two',
    pullRequestNumber: 22,
  },
] as const;

function observation(
  scope: (typeof scopes)[number],
  placement: PostedFingerprintReceiptObservation['placement'],
): PostedFingerprintReceiptObservation {
  return {
    receiptId,
    ...scope,
    ...fingerprintIdentity,
    fingerprint,
    placement,
    outcome: 'confirmed',
  };
}

async function secondHeadReview(scope: (typeof scopes)[number], suffix: string) {
  const base = await runMockReview({
    ...scope,
    headSha: suffix.repeat(40),
    files: [{ path: 'src/shared.ts', content: 'export const value = 2;\n' }],
  });
  const makeFinding = (id: string, findingFingerprint: string): Finding => ({
    id,
    fingerprint: findingFingerprint,
    agentId: base.execution.agent.key,
    title: id,
    body: 'synthetic finding',
    severity: 'high',
    evidenceLevel: 'static_tool',
    confidence: 0.9,
    file: 'src/shared.ts',
    line: 1,
    status: 'open',
    headSha: base.headSha,
  });
  return {
    ...base,
    fingerprintIdentity,
    findings: [makeFinding('a-shared', fingerprint), makeFinding('z-fresh', 'fresh-fingerprint')],
    policy: { ...base.policy, values: { ...base.policy.values, maxInlineComments: 1 } },
  };
}

function project(batch: PostedFingerprintReceiptBatch) {
  const projected = projectPostedFingerprintHistory(batch);
  expect(projected.status).toBe('projected');
  if (projected.status !== 'projected') throw new Error('expected projected history');
  return projected.history;
}

it('partitions receipt replay and planner history by tenant, repository, and pull request', async () => {
  const inlineBatch: PostedFingerprintReceiptBatch = {
    ...scopes[0],
    ...fingerprintIdentity,
    complete: true,
    observations: [observation(scopes[0], 'inline'), observation(scopes[0], 'inline')],
  };
  const summaryBatch: PostedFingerprintReceiptBatch = {
    ...scopes[1],
    ...fingerprintIdentity,
    complete: true,
    observations: [observation(scopes[1], 'summary'), observation(scopes[1], 'summary')],
  };
  const inlineHistory = project(inlineBatch);
  const summaryHistory = project(summaryBatch);
  expect(inlineHistory.fingerprints).toEqual([fingerprint]);
  expect(summaryHistory.fingerprints).toEqual([]);

  const reviews = await Promise.all([
    secondHeadReview(scopes[0], 'a'),
    secondHeadReview(scopes[1], 'b'),
  ]);
  const [inlineReview, summaryReview] = reviews;
  const planForInlineScope = () =>
    planReviewWithPostedFingerprints(
      inlineReview,
      syntheticDiffContext(inlineReview),
      inlineHistory,
    );
  const planForSummaryScope = () =>
    planReviewWithPostedFingerprints(
      summaryReview,
      syntheticDiffContext(summaryReview),
      summaryHistory,
    );

  const summarizePlans = (plans: readonly ReturnType<typeof planForInlineScope>[]) =>
    plans
      .map(({ payload, postedOnSuccess }) => ({
        repository: payload.repository,
        inline: payload.noiseBudget.inlineFindingIds,
        summary: payload.noiseBudget.summaryFindingIds,
        postedOnSuccess,
      }))
      .sort((left, right) => left.repository.localeCompare(right.repository));
  const expected = [
    {
      repository: scopes[0].repository,
      inline: ['z-fresh'],
      summary: ['a-shared'],
      postedOnSuccess: ['fresh-fingerprint'],
    },
    {
      repository: scopes[1].repository,
      inline: ['a-shared'],
      summary: ['z-fresh'],
      postedOnSuccess: [fingerprint],
    },
  ];
  expect(summarizePlans([planForInlineScope(), planForSummaryScope()])).toEqual(expected);
  expect(summarizePlans([planForSummaryScope(), planForInlineScope()])).toEqual(expected);

  expect(() =>
    planReviewWithPostedFingerprints(
      inlineReview,
      syntheticDiffContext(inlineReview),
      summaryHistory,
    ),
  ).toThrow('invalid posted fingerprint history');
  expect(() =>
    planReviewWithPostedFingerprints(
      summaryReview,
      syntheticDiffContext(summaryReview),
      inlineHistory,
    ),
  ).toThrow('invalid posted fingerprint history');
});

it('keeps a blocked batch isolated from the next valid batch and preserves both inputs', () => {
  const blockedInput: PostedFingerprintReceiptBatch = {
    ...scopes[0],
    ...fingerprintIdentity,
    complete: true,
    observations: [
      observation(scopes[0], 'inline'),
      { ...observation(scopes[0], 'inline'), receiptId: 'uncertain', outcome: 'ambiguous' },
    ],
  };
  const validInput: PostedFingerprintReceiptBatch = {
    ...scopes[1],
    ...fingerprintIdentity,
    complete: true,
    observations: [observation(scopes[1], 'summary')],
  };
  const blockedBefore = structuredClone(blockedInput);
  const validBefore = structuredClone(validInput);

  expect(projectPostedFingerprintHistory(blockedInput)).toEqual({
    status: 'blocked',
    reason: 'ambiguous',
  });
  const validHistory = project(validInput);

  expect(validHistory.fingerprints).toEqual([]);
  expect(blockedInput).toEqual(blockedBefore);
  expect(validInput).toEqual(validBefore);
});
