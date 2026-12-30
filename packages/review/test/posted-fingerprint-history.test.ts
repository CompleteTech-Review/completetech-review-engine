import { expect, it } from 'vitest';
import type { Finding } from '@ctr/core';
import { runMockReview } from '../src/pipeline.js';
import { projectPostedFingerprintHistory } from '../src/posted-fingerprint-history.js';
import type { PostedFingerprintReceiptObservation } from '../src/posted-fingerprint-history.js';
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

it('projects replayed confirmed inline receipts and feeds the planner across heads', async () => {
  const first = await runMockReview({
    tenantId: scope.tenantId,
    repository: scope.repository,
    pullRequestNumber: scope.pullRequestNumber,
    headSha: 'a'.repeat(40),
    files: [{ path: 'src/a.ts', content: 'const a = 1;\n' }],
  });
  const batch = {
    ...scope,
    complete: true,
    observations: [observation(), observation()],
  };
  const projected = projectPostedFingerprintHistory(batch);
  expect(projected.status).toBe('projected');
  if (projected.status !== 'projected') throw new Error('expected projected history');
  expect(projected.history.fingerprints).toEqual(['old-fingerprint']);

  const secondBase = await runMockReview({
    tenantId: scope.tenantId,
    repository: scope.repository,
    pullRequestNumber: scope.pullRequestNumber,
    headSha: 'b'.repeat(40),
    files: [{ path: 'src/a.ts', content: 'const b = 2;\n' }],
  });
  const makeFinding = (id: string, fingerprint: string): Finding => ({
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
    findings: [makeFinding('old', 'old-fingerprint'), makeFinding('new', 'new-fingerprint')],
    policy: { ...secondBase.policy, values: { ...secondBase.policy.values, maxInlineComments: 1 } },
  };
  const plan = planReviewWithPostedFingerprints(
    second,
    syntheticDiffContext(second),
    projected.history,
  );
  expect(plan.payload.noiseBudget.summaryFindingIds).toEqual(['old']);
  expect(plan.payload.noiseBudget.inlineFindingIds).toEqual(['new']);
  expect(plan.postedOnSuccess).toEqual(['new-fingerprint']);
  expect(first.headSha).not.toBe(second.headSha);
});

it('excludes summary, planned, and definitively failed observations', () => {
  const result = projectPostedFingerprintHistory({
    ...scope,
    complete: true,
    observations: [
      observation({ receiptId: 'summary', fingerprint: 'summary', placement: 'summary' }),
      observation({ receiptId: 'planned', fingerprint: 'planned', outcome: 'planned' }),
      observation({ receiptId: 'failed', fingerprint: 'failed', outcome: 'failed' }),
    ],
  });
  expect(result).toEqual({
    status: 'projected',
    history: {
      tenantId: scope.tenantId,
      repository: scope.repository,
      pullRequestNumber: scope.pullRequestNumber,
      fingerprintIdentity: identity,
      fingerprints: [],
    },
  });
});

it('preserves opaque nonblank identity values exactly', () => {
  const result = projectPostedFingerprintHistory({
    ...scope,
    tenantId: ' tenant ',
    repository: ' Sample/Repo ',
    algorithm: ' ctr-finding/v2 ',
    anchorCodec: ' typescript-5.9.3/ast-v1 ',
    complete: true,
    observations: [
      observation({
        tenantId: ' tenant ',
        repository: ' sample/repo ',
        algorithm: ' ctr-finding/v2 ',
        anchorCodec: ' typescript-5.9.3/ast-v1 ',
        receiptId: ' receipt-1 ',
        fingerprint: ' old-fingerprint ',
      }),
    ],
  });
  expect(result).toEqual({
    status: 'projected',
    history: {
      tenantId: ' tenant ',
      repository: ' Sample/Repo ',
      pullRequestNumber: scope.pullRequestNumber,
      fingerprintIdentity: {
        algorithm: ' ctr-finding/v2 ',
        anchorCodec: ' typescript-5.9.3/ast-v1 ',
      },
      fingerprints: [' old-fingerprint '],
    },
  });
});

it('blocks whitespace-only batch and observation identities without partial history in either order', () => {
  const valid = observation({ receiptId: 'valid', fingerprint: 'valid-fingerprint' });
  const invalidReceipt = observation({ receiptId: ' \t ' });
  const invalidFingerprint = observation({ fingerprint: '\n ' });

  for (const observations of [
    [valid, invalidReceipt],
    [invalidReceipt, valid],
    [valid, invalidFingerprint],
    [invalidFingerprint, valid],
    [valid, observation({ receiptId: 'summary-blank', fingerprint: ' ', placement: 'summary' })],
    [
      valid,
      observation({ receiptId: ' ', fingerprint: 'summary-fingerprint', placement: 'summary' }),
    ],
    [observation({ receiptId: 'failed-blank', fingerprint: '\t', outcome: 'failed' }), valid],
    [observation({ receiptId: '\n', fingerprint: 'failed-fingerprint', outcome: 'failed' }), valid],
  ]) {
    expect(projectPostedFingerprintHistory({ ...scope, complete: true, observations })).toEqual({
      status: 'blocked',
      reason: 'invalid',
    });
  }

  for (const field of ['tenantId', 'repository', 'algorithm', 'anchorCodec'] as const) {
    const blankScope = { ...scope, [field]: ' \n ' };
    const matchedObservation = observation({ [field]: blankScope[field] });
    expect(
      projectPostedFingerprintHistory({
        ...blankScope,
        complete: true,
        observations: [matchedObservation],
      }),
    ).toEqual({ status: 'blocked', reason: 'invalid' });
  }
});

it('blocks incomplete, ambiguous, mismatched, and conflicting receipt batches', () => {
  const base = { ...scope, complete: true, observations: [observation()] };
  expect(projectPostedFingerprintHistory({ ...base, complete: false })).toEqual({
    status: 'blocked',
    reason: 'incomplete',
  });
  expect(
    projectPostedFingerprintHistory({
      ...base,
      observations: [observation({ outcome: 'ambiguous' })],
    }),
  ).toEqual({ status: 'blocked', reason: 'ambiguous' });
  for (const changed of [
    observation({ tenantId: 'other' }),
    observation({ repository: 'other/repo' }),
    observation({ pullRequestNumber: 8 }),
    observation({ algorithm: 'other' }),
    observation({ anchorCodec: 'other' }),
  ]) {
    expect(projectPostedFingerprintHistory({ ...base, observations: [changed] }).status).toBe(
      'blocked',
    );
  }
  expect(
    projectPostedFingerprintHistory({
      ...base,
      observations: [observation(), observation({ fingerprint: 'different' })],
    }),
  ).toEqual({ status: 'blocked', reason: 'conflict' });
});
