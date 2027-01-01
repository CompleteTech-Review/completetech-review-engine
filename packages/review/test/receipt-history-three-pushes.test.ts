import { expect, it } from 'vitest';
import type { Finding } from '@ctr/core';
import { runMockReview } from '../src/pipeline.js';
import {
  projectPostedFingerprintHistory,
  type PostedFingerprintReceiptBatch,
  type PostedFingerprintReceiptObservation,
} from '../src/posted-fingerprint-history.js';
import { planReviewWithPostedFingerprints } from '../src/publisher.js';
import { syntheticDiffContext } from './support/synthetic-diff-context.js';

const identity = { algorithm: 'ctr-finding/v2', anchorCodec: 'typescript-5.9.3/ast-v1' };
const scope = {
  tenantId: 'tenant',
  repository: 'sample/repo',
  pullRequestNumber: 19,
  ...identity,
};

const head1 = 'a'.repeat(40);
const head2 = 'b'.repeat(40);
const head3 = 'c'.repeat(40);

const fpA = 'fp-finding-a';
const fpB = 'fp-finding-b';
const fpC = 'fp-finding-c';

function receipt(
  overrides: Partial<PostedFingerprintReceiptObservation>,
): PostedFingerprintReceiptObservation {
  return {
    receiptId: 'receipt-a',
    ...scope,
    fingerprint: fpA,
    placement: 'inline',
    outcome: 'confirmed',
    ...overrides,
  };
}

function buildBatch(
  observations: readonly PostedFingerprintReceiptObservation[],
  complete = true,
): PostedFingerprintReceiptBatch {
  return {
    ...scope,
    complete,
    observations: [...observations],
  };
}

async function buildHead(
  headSha: string,
  specs: readonly { id: string; fingerprint: string; line: number; confidence: number }[],
  maxInlineComments: number,
) {
  const base = await runMockReview({
    tenantId: scope.tenantId,
    repository: scope.repository,
    pullRequestNumber: scope.pullRequestNumber,
    headSha,
    files: [{ path: 'src/target.ts', content: 'const a = 1;\nconst b = 2;\nconst c = 3;\n' }],
  });
  const findings: Finding[] = specs.map((spec) => ({
    id: spec.id,
    fingerprint: spec.fingerprint,
    agentId: base.execution.agent.key,
    title: spec.id,
    body: `synthetic finding ${spec.id}`,
    severity: 'high',
    evidenceLevel: 'static_tool',
    confidence: spec.confidence,
    file: 'src/target.ts',
    line: spec.line,
    status: 'open',
    headSha: base.headSha,
  }));
  return {
    ...base,
    fingerprintIdentity: identity,
    findings,
    policy: {
      ...base.policy,
      values: { ...base.policy.values, maxInlineComments },
    },
  };
}

it('keeps A and B summary-only when A vanishes on push 2 and returns on push 3 with C', async () => {
  // Push 1: rebuild an empty complete batch, plan A inline, then confirm receipt A.
  const push1Batch = buildBatch([]);
  const push1Projected = projectPostedFingerprintHistory(push1Batch);
  expect(push1Projected).toEqual({
    status: 'projected',
    history: {
      tenantId: scope.tenantId,
      repository: scope.repository,
      pullRequestNumber: scope.pullRequestNumber,
      fingerprintIdentity: identity,
      fingerprints: [],
    },
  });
  if (push1Projected.status !== 'projected') throw new Error('expected push 1 projection');

  const review1 = await buildHead(
    head1,
    [{ id: 'A', fingerprint: fpA, line: 1, confidence: 0.99 }],
    1,
  );
  const plan1 = planReviewWithPostedFingerprints(
    review1,
    syntheticDiffContext(review1),
    push1Projected.history,
  );
  expect(plan1.payload.noiseBudget.inlineFindingIds).toEqual(['A']);
  expect(plan1.payload.noiseBudget.summaryFindingIds).toEqual([]);
  expect(plan1.postedOnSuccess).toEqual([fpA]);

  const receiptA = receipt({ receiptId: 'receipt-a', fingerprint: fpA });

  // Push 2: omit A from the review findings, rebuild the complete batch with receipt A,
  // plan B inline, then confirm receipt B.
  const push2Batch = buildBatch([receiptA]);
  const push2Projected = projectPostedFingerprintHistory(push2Batch);
  expect(push2Projected.status).toBe('projected');
  if (push2Projected.status !== 'projected') throw new Error('expected push 2 projection');
  expect(push2Projected.history.fingerprints).toEqual([fpA]);

  const review2 = await buildHead(
    head2,
    [{ id: 'B', fingerprint: fpB, line: 2, confidence: 0.95 }],
    1,
  );
  const plan2 = planReviewWithPostedFingerprints(
    review2,
    syntheticDiffContext(review2),
    push2Projected.history,
  );
  expect(plan2.payload.noiseBudget.inlineFindingIds).toEqual(['B']);
  expect(plan2.payload.noiseBudget.summaryFindingIds).toEqual([]);
  expect(plan2.postedOnSuccess).toEqual([fpB]);

  const receiptB = receipt({ receiptId: 'receipt-b', fingerprint: fpB });
  const summaryC = receipt({
    receiptId: 'receipt-c-summary',
    fingerprint: fpC,
    placement: 'summary',
    outcome: 'confirmed',
  });
  const failedInlineC = receipt({
    receiptId: 'receipt-c-failed-inline',
    fingerprint: fpC,
    placement: 'inline',
    outcome: 'failed',
  });

  // Push 3: rebuild the full batch including replay of receipt A after receipt B,
  // a summary-only confirmed occurrence of C, and a failed inline attempt for C.
  const push3Observations = [receiptA, receiptB, receiptA, summaryC, failedInlineC];
  const push3Batch = buildBatch(push3Observations);
  const push3Projected = projectPostedFingerprintHistory(push3Batch);
  expect(push3Projected.status).toBe('projected');
  if (push3Projected.status !== 'projected') throw new Error('expected push 3 projection');
  expect(push3Projected.history.fingerprints).toEqual([fpA, fpB]);

  // Present A and B with higher confidence than C under a single inline slot.
  // Both earlier findings must still collapse to summary-only so C can use the slot.
  const review3 = await buildHead(
    head3,
    [
      { id: 'A', fingerprint: fpA, line: 1, confidence: 0.99 },
      { id: 'B', fingerprint: fpB, line: 2, confidence: 0.95 },
      { id: 'C', fingerprint: fpC, line: 3, confidence: 0.8 },
    ],
    1,
  );
  const plan3 = planReviewWithPostedFingerprints(
    review3,
    syntheticDiffContext(review3),
    push3Projected.history,
  );
  expect(plan3.payload.noiseBudget.summaryFindingIds).toEqual(['A', 'B']);
  expect(plan3.payload.noiseBudget.inlineFindingIds).toEqual(['C']);
  expect(plan3.postedOnSuccess).toEqual([fpC]);

  // Control: dropping receipt A from history would let A displace C from the inline slot,
  // proving omission on push 2 did not suppress A by itself.
  const withoutA = projectPostedFingerprintHistory(buildBatch([receiptB, summaryC, failedInlineC]));
  expect(withoutA.status).toBe('projected');
  if (withoutA.status !== 'projected') throw new Error('expected control projection');
  const controlPlan = planReviewWithPostedFingerprints(
    review3,
    syntheticDiffContext(review3),
    withoutA.history,
  );
  expect(controlPlan.payload.noiseBudget.inlineFindingIds).toEqual(['A']);
  expect(controlPlan.payload.noiseBudget.summaryFindingIds).toEqual(['B', 'C']);

  // A conflicting old receipt or an incomplete final inventory must block planning.
  const conflictingOldReceipt = receipt({
    receiptId: 'receipt-a',
    fingerprint: fpA,
    placement: 'summary',
    outcome: 'confirmed',
  });
  expect(
    projectPostedFingerprintHistory(buildBatch([...push3Observations, conflictingOldReceipt])),
  ).toEqual({
    status: 'blocked',
    reason: 'conflict',
  });

  expect(projectPostedFingerprintHistory(buildBatch(push3Observations, false))).toEqual({
    status: 'blocked',
    reason: 'incomplete',
  });
});

it('blocks projection when an earlier receipt conflicts on fingerprint or outcome', () => {
  const receiptA = receipt({ receiptId: 'receipt-a', fingerprint: fpA });
  const receiptB = receipt({ receiptId: 'receipt-b', fingerprint: fpB });

  for (const conflict of [
    receipt({ receiptId: 'receipt-a', fingerprint: fpC }),
    receipt({ receiptId: 'receipt-a', fingerprint: fpA, outcome: 'failed' }),
  ]) {
    const projected = projectPostedFingerprintHistory(buildBatch([receiptA, receiptB, conflict]));
    expect(projected).toEqual({ status: 'blocked', reason: 'conflict' });
  }
});
