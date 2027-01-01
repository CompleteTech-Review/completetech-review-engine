import { expect, it } from 'vitest';
import type { Finding } from '@ctr/core';
import { runMockReview } from '../src/pipeline.js';
import {
  projectPostedFingerprintHistory,
  type PostedFingerprintReceiptObservation,
} from '../src/posted-fingerprint-history.js';
import { planReviewWithPostedFingerprints } from '../src/publisher.js';
import { syntheticDiffContext } from './support/synthetic-diff-context.js';

const identity = { algorithm: 'ctr-finding/v2', anchorCodec: 'typescript-5.9.3/ast-v1' };
const scope = {
  tenantId: 'tenant',
  repository: 'sample/repo',
  pullRequestNumber: 7,
  ...identity,
};

function observation(
  overrides: Partial<PostedFingerprintReceiptObservation> = {},
): PostedFingerprintReceiptObservation {
  return {
    receiptId: 'receipt-1',
    ...scope,
    fingerprint: 'old-fingerprint',
    placement: 'inline',
    outcome: 'confirmed',
    ...overrides,
  };
}

function withFirstRowRead(
  first: PostedFingerprintReceiptObservation,
  onRead: () => void,
): PostedFingerprintReceiptObservation {
  const row = { ...first };
  Object.defineProperty(row, 'tenantId', {
    enumerable: true,
    get() {
      onRead();
      return scope.tenantId;
    },
  });
  return row;
}

it.each(['shrink', 'grow', 'replace'] as const)(
  'blocks an inventory that %s while reading the first receipt',
  (mutation) => {
    const later = observation({ receiptId: 'later', outcome: 'ambiguous' });
    const replacement = observation({ receiptId: 'replacement', outcome: 'ambiguous' });
    const rows = [
      withFirstRowRead(observation(), () => {
        if (mutation === 'shrink') rows.length = 1;
        if (mutation === 'grow') rows.push(observation({ receiptId: 'added' }));
        if (mutation === 'replace') rows[1] = replacement;
      }),
      later,
    ];

    expect(
      projectPostedFingerprintHistory({ ...scope, complete: true, observations: rows }),
    ).toEqual({ status: 'blocked', reason: 'invalid' });
  },
);

it('blocks a throwing receipt field read', () => {
  const row = { ...observation() };
  Object.defineProperty(row, 'fingerprint', {
    enumerable: true,
    get() {
      throw new Error('receipt read failed');
    },
  });

  expect(
    projectPostedFingerprintHistory({ ...scope, complete: true, observations: [row] }),
  ).toEqual({ status: 'blocked', reason: 'invalid' });
});

it('projects a stable frozen receipt batch and suppresses only its confirmed inline finding', async () => {
  const firstHead = 'a'.repeat(40);
  const secondHead = 'b'.repeat(40);
  const first = await runMockReview({
    tenantId: scope.tenantId,
    repository: scope.repository,
    pullRequestNumber: scope.pullRequestNumber,
    headSha: firstHead,
    files: [{ path: 'src/a.ts', content: 'const a = 1;\n' }],
  });
  const batch = Object.freeze({
    ...scope,
    complete: true,
    observations: Object.freeze([
      Object.freeze(observation({ receiptId: 'confirmed', fingerprint: 'old-fingerprint' })),
      Object.freeze(
        observation({
          receiptId: 'summary',
          fingerprint: 'summary-fingerprint',
          placement: 'summary',
        }),
      ),
      Object.freeze(
        observation({
          receiptId: 'planned',
          fingerprint: 'planned-fingerprint',
          outcome: 'planned',
        }),
      ),
    ]),
  });
  const projected = projectPostedFingerprintHistory(batch);
  expect(projected.status).toBe('projected');
  if (projected.status !== 'projected') throw new Error('expected projected history');
  expect(projected.history.fingerprints).toEqual(['old-fingerprint']);

  const secondBase = await runMockReview({
    tenantId: scope.tenantId,
    repository: scope.repository,
    pullRequestNumber: scope.pullRequestNumber,
    headSha: secondHead,
    files: [{ path: 'src/a.ts', content: 'const b = 2;\n' }],
  });
  const finding = (id: string, fingerprint: string): Finding => ({
    id,
    fingerprint,
    agentId: secondBase.execution.agent.key,
    title: id,
    body: 'synthetic finding',
    severity: 'high',
    evidenceLevel: 'static_tool',
    confidence: 0.9,
    file: 'src/a.ts',
    line: 1,
    status: 'open',
    headSha: secondBase.headSha,
  });
  const second = {
    ...secondBase,
    fingerprintIdentity: identity,
    findings: [finding('old', 'old-fingerprint'), finding('new', 'new-fingerprint')],
    policy: { ...secondBase.policy, values: { ...secondBase.policy.values, maxInlineComments: 1 } },
  };
  const plan = planReviewWithPostedFingerprints(
    second,
    syntheticDiffContext(second),
    projected.history,
  );
  expect(plan.payload.noiseBudget.summaryFindingIds).toEqual(['old']);
  expect(plan.payload.noiseBudget.inlineFindingIds).toEqual(['new']);
  expect(first.headSha).not.toBe(second.headSha);
});
