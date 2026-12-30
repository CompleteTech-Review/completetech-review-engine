import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import type { Finding } from '@ctr/core';
import { runMockReview } from '../src/pipeline.js';
import { planReviewRetry } from '../src/review-retry-plan.js';
import {
  projectPostedFingerprintHistory,
  type PostedFingerprintReceiptObservation,
} from '../src/posted-fingerprint-history.js';
import { planReviewWithPostedFingerprints } from '../src/publisher.js';

const identity = { algorithm: 'ctr-finding/v2', anchorCodec: 'typescript-5.9.3/ast-v1' };
const reviewKey = 'run:run-replay';
const writeKey = `ctr:1:${'c'.repeat(64)}`;
const firstHead = 'a'.repeat(40);
const secondHead = 'b'.repeat(40);
const fixture = new URL('../../../fixtures/evaluation/behavioral-v1/', import.meta.url);
const fixtureDiff = readFileSync(new URL('change.diff', fixture), 'utf8');
const diff = `diff --git a/src/start.ts b/src/start.ts\n${fixtureDiff}`;
const headContent = readFileSync(new URL('head.ts', fixture), 'utf8');

it('keeps retry uncertainty separate from confirmed inline history across two pushes', async () => {
  const pending = {
    reviewKey,
    writeKey,
    headSha: firstHead,
    currentHeadSha: firstHead,
    authorized: true,
    now: 100,
    observation: { kind: 'unknown' as const, reviewKey, writeKey },
  };
  expect(planReviewRetry(pending)).toEqual({
    action: 'defer',
    dispatch: false,
    reason: 'uncertain',
  });
  expect(
    planReviewRetry({
      ...pending,
      observation: { kind: 'absent', reviewKey, writeKey, retryAfter: 200 },
    }),
  ).toEqual({ action: 'defer', dispatch: false, reason: 'retry-after' });

  // The first write remains uncertain; it supplies no confirmed inline receipt.
  // A later independently confirmed inline receipt is the sole source of history.
  const scope = {
    tenantId: 'tenant',
    repository: 'sample/repo',
    pullRequestNumber: 7,
    ...identity,
  };
  const inlineReceipt: PostedFingerprintReceiptObservation = {
    receiptId: 'inline-receipt-1',
    ...scope,
    fingerprint: 'replayed-fingerprint',
    placement: 'inline',
    outcome: 'confirmed',
  };
  const summaryReceipt: PostedFingerprintReceiptObservation = {
    ...inlineReceipt,
    receiptId: 'summary-receipt',
    fingerprint: 'summary-control',
    placement: 'summary',
  };
  const projected = projectPostedFingerprintHistory({
    ...scope,
    complete: true,
    observations: [inlineReceipt, inlineReceipt, summaryReceipt],
  });
  expect(projected.status).toBe('projected');
  if (projected.status !== 'projected') throw new Error('expected confirmed inline history');
  expect(projected.history.fingerprints).toEqual(['replayed-fingerprint']);

  const base = await runMockReview({
    tenantId: scope.tenantId,
    repository: scope.repository,
    pullRequestNumber: scope.pullRequestNumber,
    headSha: secondHead,
    files: [{ path: 'src/start.ts', content: headContent }],
  });
  const finding = (id: string, fingerprint: string): Finding => ({
    id,
    fingerprint,
    agentId: base.execution.agent.key,
    title: id,
    body: 'fixture anchored finding',
    severity: 'high',
    evidenceLevel: 'static_tool',
    confidence: 0.9,
    file: 'src/start.ts',
    line: 2,
    status: 'open',
    headSha: base.headSha,
  });
  const second = {
    ...base,
    fingerprintIdentity: identity,
    findings: [
      finding('replayed', 'replayed-fingerprint'),
      finding('distinct', 'distinct-fingerprint'),
    ],
    policy: { ...base.policy, values: { ...base.policy.values, maxInlineComments: 2 } },
  };
  const context = {
    snapshot: {
      owner: 'sample',
      repo: 'repo',
      pullNumber: 7,
      headSha: secondHead,
      diff,
      files: [
        {
          filename: 'src/start.ts',
          status: 'modified',
          sha: createHash('sha1')
            .update(`blob ${Buffer.byteLength(headContent)}\0`)
            .update(headContent)
            .digest('hex'),
          additions: 1,
          deletions: 0,
          changes: 1,
          content: headContent,
        },
      ],
    },
  };
  const plan = planReviewWithPostedFingerprints(second, context, projected.history);
  expect(plan.payload.noiseBudget.inlineFindingIds).toEqual(['distinct']);
  expect(plan.payload.noiseBudget.summaryFindingIds).toEqual(['replayed']);
  expect(plan.postedOnSuccess).toEqual(['distinct-fingerprint']);
});
