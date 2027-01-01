import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import type { Finding } from '@ctr/core';
import { runMockReview } from '../src/pipeline.js';
import {
  projectPostedFingerprintHistory,
  type PostedFingerprintReceiptBatch,
  type PostedFingerprintReceiptObservation,
} from '../src/posted-fingerprint-history.js';
import { planReviewWithPostedFingerprints } from '../src/publisher.js';

const scope = {
  tenantId: 'tenant',
  repository: 'sample/repo',
  pullRequestNumber: 7,
  algorithm: 'ctr-finding/v2',
  anchorCodec: 'typescript-5.9.3/ast-v1',
};

const identity = {
  algorithm: scope.algorithm,
  anchorCodec: scope.anchorCodec,
};

const secondHead = 'b'.repeat(40);
const fixture = new URL('../../../fixtures/evaluation/behavioral-v1/', import.meta.url);
const fixtureDiff = readFileSync(new URL('change.diff', fixture), 'utf8');
const diff = `diff --git a/src/start.ts b/src/start.ts\n${fixtureDiff}`;
const headContent = readFileSync(new URL('head.ts', fixture), 'utf8');

function row(
  overrides: Partial<PostedFingerprintReceiptObservation> = {},
): PostedFingerprintReceiptObservation {
  return {
    receiptId: 'receipt-1',
    ...scope,
    fingerprint: 'fp-1',
    placement: 'inline',
    outcome: 'confirmed',
    ...overrides,
  };
}

function batch(
  observations: readonly PostedFingerprintReceiptObservation[],
): PostedFingerprintReceiptBatch {
  return { ...scope, complete: true, observations };
}

function mutatingFirstRow(
  mutate: () => void,
  overrides: Partial<PostedFingerprintReceiptObservation> = {},
): {
  observation: PostedFingerprintReceiptObservation;
  reads: Record<keyof PostedFingerprintReceiptObservation, number>;
} {
  const base = row(overrides);
  const reads: Record<keyof PostedFingerprintReceiptObservation, number> = {
    receiptId: 0,
    tenantId: 0,
    repository: 0,
    pullRequestNumber: 0,
    algorithm: 0,
    anchorCodec: 0,
    fingerprint: 0,
    placement: 0,
    outcome: 0,
  };
  let mutated = false;

  const observation = {} as PostedFingerprintReceiptObservation;
  for (const key of Object.keys(base) as Array<keyof PostedFingerprintReceiptObservation>) {
    Object.defineProperty(observation, key, {
      enumerable: true,
      get() {
        reads[key] += 1;
        if (key === 'fingerprint' && !mutated) {
          mutated = true;
          mutate();
        }
        return base[key];
      },
    });
  }

  return { observation, reads };
}

async function planPushWithHistory(
  history: Extract<
    ReturnType<typeof projectPostedFingerprintHistory>,
    { status: 'projected' }
  >['history'],
  findingFingerprints: Array<{ id: string; fingerprint: string }>,
) {
  const base = await runMockReview({
    tenantId: scope.tenantId,
    repository: scope.repository,
    pullRequestNumber: scope.pullRequestNumber,
    headSha: secondHead,
    files: [{ path: 'src/start.ts', content: headContent }],
  });
  const findings: Finding[] = findingFingerprints.map(({ id, fingerprint }) => ({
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
  }));
  const review = {
    ...base,
    fingerprintIdentity: identity,
    findings,
    policy: { ...base.policy, values: { ...base.policy.values, maxInlineComments: 4 } },
  };
  const context = {
    snapshot: {
      owner: 'sample',
      repo: 'repo',
      pullNumber: scope.pullRequestNumber,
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
  return planReviewWithPostedFingerprints(review, context, history);
}

it('preserves a later confirmed receipt when the first row shortens the array', async () => {
  const observations: PostedFingerprintReceiptObservation[] = [];
  const { observation: first, reads } = mutatingFirstRow(
    () => {
      observations.length = 1;
    },
    { receiptId: 'receipt-1', fingerprint: 'fp-first' },
  );
  observations.push(first, row({ receiptId: 'receipt-2', fingerprint: 'fp-second' }));

  const projected = projectPostedFingerprintHistory(batch(observations));
  expect(projected).toEqual({
    status: 'projected',
    history: {
      tenantId: scope.tenantId,
      repository: scope.repository,
      pullRequestNumber: scope.pullRequestNumber,
      fingerprintIdentity: identity,
      fingerprints: ['fp-first', 'fp-second'],
    },
  });
  expect(Object.values(reads).every((count) => count === 1)).toBe(true);

  if (projected.status !== 'projected') throw new Error('expected projected history');
  const plan = await planPushWithHistory(projected.history, [
    { id: 'first', fingerprint: 'fp-first' },
    { id: 'second', fingerprint: 'fp-second' },
    { id: 'fresh', fingerprint: 'fp-fresh' },
  ]);
  expect(plan.payload.noiseBudget.inlineFindingIds).toEqual(['fresh']);
  expect(plan.payload.noiseBudget.summaryFindingIds).toEqual(['first', 'second']);
  expect(plan.postedOnSuccess).toEqual(['fp-fresh']);
});

it('blocks an ambiguous later receipt even when the first row shortens the array', () => {
  const observations: PostedFingerprintReceiptObservation[] = [];
  const { observation: first, reads } = mutatingFirstRow(
    () => {
      observations.length = 1;
    },
    { receiptId: 'receipt-1', fingerprint: 'fp-first' },
  );
  observations.push(
    first,
    row({ receiptId: 'receipt-ambiguous', fingerprint: 'fp-amb', outcome: 'ambiguous' }),
  );

  expect(projectPostedFingerprintHistory(batch(observations))).toEqual({
    status: 'blocked',
    reason: 'ambiguous',
  });
  expect(Object.values(reads).every((count) => count === 1)).toBe(true);
});

it('uses the original later member when the first row replaces it', async () => {
  const observations: PostedFingerprintReceiptObservation[] = [];
  const { observation: first, reads } = mutatingFirstRow(
    () => {
      observations[1] = row({
        receiptId: 'receipt-replacement',
        fingerprint: 'fp-replacement',
        outcome: 'confirmed',
      });
    },
    { receiptId: 'receipt-1', fingerprint: 'fp-first' },
  );
  observations.push(first, row({ receiptId: 'receipt-original', fingerprint: 'fp-original' }));

  const projected = projectPostedFingerprintHistory(batch(observations));
  expect(projected).toEqual({
    status: 'projected',
    history: {
      tenantId: scope.tenantId,
      repository: scope.repository,
      pullRequestNumber: scope.pullRequestNumber,
      fingerprintIdentity: identity,
      fingerprints: ['fp-first', 'fp-original'],
    },
  });
  expect(Object.values(reads).every((count) => count === 1)).toBe(true);

  if (projected.status !== 'projected') throw new Error('expected projected history');
  const plan = await planPushWithHistory(projected.history, [
    { id: 'orig', fingerprint: 'fp-original' },
    { id: 'repl', fingerprint: 'fp-replacement' },
  ]);
  expect(plan.payload.noiseBudget.inlineFindingIds).toEqual(['repl']);
  expect(plan.payload.noiseBudget.summaryFindingIds).toEqual(['orig']);
  expect(plan.postedOnSuccess).toEqual(['fp-replacement']);
});

it('ignores a row appended while reading the first row', async () => {
  const observations: PostedFingerprintReceiptObservation[] = [];
  const { observation: first, reads } = mutatingFirstRow(
    () => {
      observations.push(
        row({ receiptId: 'receipt-appended', fingerprint: 'fp-appended', outcome: 'confirmed' }),
      );
    },
    { receiptId: 'receipt-1', fingerprint: 'fp-first' },
  );
  observations.push(first);

  const projected = projectPostedFingerprintHistory(batch(observations));
  expect(projected).toEqual({
    status: 'projected',
    history: {
      tenantId: scope.tenantId,
      repository: scope.repository,
      pullRequestNumber: scope.pullRequestNumber,
      fingerprintIdentity: identity,
      fingerprints: ['fp-first'],
    },
  });
  expect(Object.values(reads).every((count) => count === 1)).toBe(true);

  if (projected.status !== 'projected') throw new Error('expected projected history');
  const plan = await planPushWithHistory(projected.history, [
    { id: 'first', fingerprint: 'fp-first' },
    { id: 'appended', fingerprint: 'fp-appended' },
  ]);
  expect(plan.payload.noiseBudget.inlineFindingIds).toEqual(['appended']);
  expect(plan.payload.noiseBudget.summaryFindingIds).toEqual(['first']);
  expect(plan.postedOnSuccess).toEqual(['fp-appended']);
});

it('blocks conflict when the first row removes a conflicting duplicate', () => {
  const observations: PostedFingerprintReceiptObservation[] = [];
  const { observation: first, reads } = mutatingFirstRow(
    () => {
      observations.pop();
    },
    { receiptId: 'receipt-dup', fingerprint: 'fp-first' },
  );
  observations.push(first, row({ receiptId: 'receipt-dup', fingerprint: 'fp-conflict' }));

  expect(projectPostedFingerprintHistory(batch(observations))).toEqual({
    status: 'blocked',
    reason: 'conflict',
  });
  expect(Object.values(reads).every((count) => count === 1)).toBe(true);
});

it('preserves summary exclusion, replay collapse, and single reads on an observation', () => {
  const reads: Record<keyof PostedFingerprintReceiptObservation, number> = {
    receiptId: 0,
    tenantId: 0,
    repository: 0,
    pullRequestNumber: 0,
    algorithm: 0,
    anchorCodec: 0,
    fingerprint: 0,
    placement: 0,
    outcome: 0,
  };
  const base = row({ receiptId: 'receipt-inline', fingerprint: 'fp-inline' });
  const observed = {} as PostedFingerprintReceiptObservation;
  for (const key of Object.keys(base) as Array<keyof PostedFingerprintReceiptObservation>) {
    Object.defineProperty(observed, key, {
      enumerable: true,
      get() {
        reads[key] += 1;
        return base[key];
      },
    });
  }

  const projected = projectPostedFingerprintHistory(
    batch([
      observed,
      row({ receiptId: 'receipt-inline', fingerprint: 'fp-inline' }),
      row({ receiptId: 'receipt-summary', fingerprint: 'fp-summary', placement: 'summary' }),
    ]),
  );

  expect(projected).toEqual({
    status: 'projected',
    history: {
      tenantId: scope.tenantId,
      repository: scope.repository,
      pullRequestNumber: scope.pullRequestNumber,
      fingerprintIdentity: identity,
      fingerprints: ['fp-inline'],
    },
  });
  expect(Object.values(reads).every((count) => count === 1)).toBe(true);
});
