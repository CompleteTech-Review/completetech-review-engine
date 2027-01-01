import { expect, it } from 'vitest';
import type { Finding } from '@ctr/core';
import { runMockReview } from '../src/pipeline.js';
import {
  projectPostedFingerprintHistory,
  type PostedFingerprintReceiptObservation,
} from '../src/posted-fingerprint-history.js';
import { planReviewRetry } from '../src/review-retry-plan.js';
import { planReviewWithPostedFingerprints, renderDryRunPayload } from '../src/publisher.js';
import { syntheticDiffContext } from './support/synthetic-diff-context.js';

const identity = { algorithm: 'ctr-finding/v2', anchorCodec: 'typescript-5.9.3/ast-v1' };
const reviewKey = 'run:inline-update';
const originalWriteKey = `ctr:1:${'a'.repeat(64)}`;
const updateWriteKey = `ctr:1:${'b'.repeat(64)}`;
const firstHead = 'a'.repeat(40);
const nextHead = 'b'.repeat(40);
const laterHead = 'c'.repeat(40);
const scope = {
  tenantId: 'tenant-synthetic',
  repository: 'sample/repo',
  pullRequestNumber: 11,
  ...identity,
};

it('projects inline evidence for a deliberate review update only after separate confirmation', async () => {
  const base = await runMockReview({
    tenantId: scope.tenantId,
    repository: scope.repository,
    pullRequestNumber: scope.pullRequestNumber,
    headSha: firstHead,
    files: [{ path: 'src/review.ts', content: 'export const review = true;\n' }],
  });
  const finding = (id: string, fingerprint: string, headSha: string): Finding => ({
    id,
    fingerprint,
    agentId: base.execution.agent.key,
    title: `Synthetic ${id}`,
    body: `Synthetic evidence for ${id}`,
    severity: 'high',
    evidenceLevel: 'static_tool',
    confidence: 0.95,
    file: 'src/review.ts',
    line: 1,
    status: 'open',
    headSha,
  });
  const onHead = (headSha: string, findings: Finding[]) => ({
    ...base,
    headSha,
    fingerprintIdentity: identity,
    findings,
    policy: { ...base.policy, values: { ...base.policy.values, maxInlineComments: 3 } },
  });
  const original = finding('original', 'fingerprint-original', firstHead);
  const initial = onHead(firstHead, [original]);
  const initialPayload = renderDryRunPayload(initial, syntheticDiffContext(initial));
  expect(initialPayload.writes).toEqual([]);
  expect(initialPayload.review.comments).toHaveLength(1);

  const originalReceipt: PostedFingerprintReceiptObservation = {
    receiptId: 'receipt-original-inline',
    ...scope,
    fingerprint: original.fingerprint,
    placement: 'inline',
    outcome: 'confirmed',
  };
  const initialHistory = projectPostedFingerprintHistory({
    ...scope,
    complete: true,
    observations: [originalReceipt],
  });
  expect(initialHistory.status).toBe('projected');
  if (initialHistory.status !== 'projected') throw new Error('expected initial inline history');

  const candidate = finding('update-candidate', 'fingerprint-update', nextHead);
  const updateResult = onHead(nextHead, [
    finding('original-next-head', original.fingerprint, nextHead),
    candidate,
  ]);
  const updateInput = {
    reviewKey,
    writeKey: updateWriteKey,
    headSha: nextHead,
    currentHeadSha: nextHead,
    authorized: true,
    update: { targetReviewId: 73, previousWriteKey: originalWriteKey },
  };
  expect(
    planReviewRetry({
      ...updateInput,
      now: 50,
      observation: { kind: 'pending', reviewKey, writeKey: updateWriteKey },
    }),
  ).toEqual({ action: 'reconcile', dispatch: false });
  expect(
    planReviewRetry({
      ...updateInput,
      now: 99,
      observation: { kind: 'absent', reviewKey, writeKey: updateWriteKey, retryAfter: 100 },
    }),
  ).toEqual({ action: 'defer', dispatch: false, reason: 'retry-after' });
  expect(
    planReviewRetry({
      ...updateInput,
      now: 100,
      observation: { kind: 'absent', reviewKey, writeKey: updateWriteKey, retryAfter: 100 },
    }),
  ).toEqual({
    action: 'update',
    dispatch: true,
    reviewKey,
    writeKey: updateWriteKey,
    targetReviewId: 73,
  });

  const updatePlan = planReviewWithPostedFingerprints(
    updateResult,
    syntheticDiffContext(updateResult),
    initialHistory.history,
  );
  expect(updatePlan.payload.writes).toEqual([]);
  expect(updatePlan.payload.noiseBudget.inlineFindingIds).toEqual(['update-candidate']);
  expect(updatePlan.payload.noiseBudget.summaryFindingIds).toEqual(['original-next-head']);
  expect(updatePlan.postedOnSuccess).toEqual(['fingerprint-update']);

  const accepted = planReviewRetry({
    ...updateInput,
    now: 101,
    observation: {
      kind: 'accepted',
      reviewKey,
      writeKey: updateWriteKey,
      reviewId: 73,
      headSha: nextHead,
      bodyDigest: 'sha256:synthetic-update-body',
    },
  });
  expect(accepted).toMatchObject({
    action: 'return-receipt',
    dispatch: false,
    receipt: { reviewId: 73 },
  });
  if (accepted.action !== 'return-receipt') throw new Error('expected accepted update receipt');
  expect(
    planReviewRetry({
      ...updateInput,
      now: 102,
      observation: {
        kind: 'completed',
        reviewKey,
        writeKey: updateWriteKey,
        receipt: accepted.receipt,
      },
    }),
  ).toEqual({ action: 'return-receipt', receipt: accepted.receipt, dispatch: false });
  expect(() =>
    planReviewRetry({
      ...updateInput,
      now: 103,
      observation: {
        kind: 'accepted',
        reviewKey,
        writeKey: updateWriteKey,
        reviewId: 74,
        headSha: nextHead,
        bodyDigest: 'sha256:wrong-review',
      },
    }),
  ).toThrow(/accepted review observation/);

  // A completed review body update says nothing about whether its candidate comment landed.
  const bodyOnlyHistory = projectPostedFingerprintHistory({
    ...scope,
    complete: true,
    observations: [originalReceipt],
  });
  expect(bodyOnlyHistory.status).toBe('projected');
  if (bodyOnlyHistory.status !== 'projected') throw new Error('expected body-only projection');
  expect(bodyOnlyHistory.history.fingerprints).toEqual(['fingerprint-original']);

  const candidateReceipt: PostedFingerprintReceiptObservation = {
    receiptId: 'receipt-update-inline',
    ...scope,
    fingerprint: candidate.fingerprint,
    placement: 'inline',
    outcome: 'confirmed',
  };
  const afterIndependentInline = projectPostedFingerprintHistory({
    ...scope,
    complete: true,
    observations: [originalReceipt, candidateReceipt],
  });
  expect(afterIndependentInline.status).toBe('projected');
  if (afterIndependentInline.status !== 'projected')
    throw new Error('expected confirmed update inline');
  expect(afterIndependentInline.history.fingerprints).toEqual([
    'fingerprint-original',
    'fingerprint-update',
  ]);

  const later = onHead(laterHead, [
    finding('original-later', original.fingerprint, laterHead),
    finding('update-later', candidate.fingerprint, laterHead),
    finding('still-new', 'fingerprint-new', laterHead),
  ]);
  const laterPlan = planReviewWithPostedFingerprints(
    later,
    syntheticDiffContext(later),
    afterIndependentInline.history,
  );
  expect(laterPlan.payload.noiseBudget.inlineFindingIds).toEqual(['still-new']);
  expect(laterPlan.payload.noiseBudget.summaryFindingIds).toEqual([
    'original-later',
    'update-later',
  ]);

  expect(
    projectPostedFingerprintHistory({
      ...scope,
      complete: true,
      observations: [originalReceipt, { ...candidateReceipt, outcome: 'ambiguous' }],
    }),
  ).toEqual({ status: 'blocked', reason: 'ambiguous' });
});
