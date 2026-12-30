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

function receipt(
  receiptId: string,
  fingerprint: string,
  overrides: Partial<PostedFingerprintReceiptObservation> = {},
): PostedFingerprintReceiptObservation {
  return {
    receiptId,
    ...scope,
    fingerprint,
    placement: 'inline',
    outcome: 'confirmed',
    ...overrides,
  };
}

function summaryOnlySection(body: string): string {
  const marker = '### Summary-only findings';
  const index = body.indexOf(marker);
  if (index === -1) throw new Error('missing summary-only findings section');
  return body.slice(index);
}

function makeFindings(agentId: string, headSha: string): Finding[] {
  const build = (id: string, fingerprint: string, confidence: number, line: number): Finding => ({
    id,
    fingerprint,
    agentId,
    title: `Finding ${id} ${fingerprint}`,
    body: `Synthetic body for ${id}`,
    severity: 'high',
    evidenceLevel: 'static_tool',
    confidence,
    file: 'src/a.ts',
    line,
    status: 'open',
    headSha,
  });

  return [
    build('alpha-first', 'fp-alpha', 0.95, 1),
    build('alpha-dup', 'fp-alpha', 0.94, 2),
    build('beta', 'fp-beta', 0.9, 3),
    build('gamma', 'fp-gamma', 0.85, 4),
    build('delta', 'fp-delta', 0.8, 5),
  ];
}

async function runHead(headSha: string, maxInlineComments: number) {
  const base = await runMockReview({
    tenantId: scope.tenantId,
    repository: scope.repository,
    pullRequestNumber: scope.pullRequestNumber,
    headSha,
    files: [
      {
        path: 'src/a.ts',
        content: [
          'const a = 1;',
          'const b = 2;',
          'const c = 3;',
          'const d = 4;',
          'const e = 5;',
          '',
        ].join('\n'),
      },
    ],
  });

  return {
    ...base,
    fingerprintIdentity: identity,
    findings: makeFindings(base.execution.agent.key, base.headSha),
    policy: {
      ...base.policy,
      values: {
        ...base.policy.values,
        maxInlineComments,
      },
    },
  };
}

it('replays reordered and duplicated receipts across three heads under a tight inline budget', async () => {
  // Head 1: empty history, five eligible findings (including repeated fp-alpha), budget 2.
  const head1 = await runHead('a'.repeat(40), 2);
  const initialProjection = projectPostedFingerprintHistory({
    ...scope,
    complete: true,
    observations: [],
  });
  expect(initialProjection.status).toBe('projected');
  if (initialProjection.status !== 'projected') throw new Error('expected projected history');
  expect(initialProjection.history.fingerprints).toEqual([]);

  const plan1 = planReviewWithPostedFingerprints(
    head1,
    syntheticDiffContext(head1),
    initialProjection.history,
  );
  expect(plan1.payload.writes).toEqual([]);
  expect(plan1.payload.noiseBudget).toEqual({
    maxInlineComments: 2,
    evaluated: 5,
    inlineFindingIds: ['alpha-first', 'beta'],
    summaryFindingIds: ['alpha-dup', 'gamma', 'delta'],
  });
  expect(plan1.postedOnSuccess).toEqual(['fp-alpha', 'fp-beta']);
  expect(plan1.payload.summary.findings).toEqual({
    total: 5,
    inline: 2,
    summaryOnly: 3,
  });
  expect(plan1.payload.review.comments).toHaveLength(2);
  const summary1 = summaryOnlySection(plan1.payload.review.body);
  expect(summary1).toContain('Finding alpha-dup fp-alpha');
  expect(summary1).toContain('Finding gamma fp-gamma');
  expect(summary1).toContain('Finding delta fp-delta');

  // Record only the confirmed subset of head 1 inline posts (fp-alpha), plus a
  // definitively failed post (fp-beta), a planned post (fp-gamma), and a confirmed
  // summary-only post (fp-delta). Reorder and duplicate receipts before projecting.
  const r1Alpha = receipt('r1-alpha', 'fp-alpha', { placement: 'inline', outcome: 'confirmed' });
  const r1BetaFailed = receipt('r1-beta', 'fp-beta', { placement: 'inline', outcome: 'failed' });
  const r1GammaPlanned = receipt('r1-gamma', 'fp-gamma', {
    placement: 'inline',
    outcome: 'planned',
  });
  const r1DeltaSummary = receipt('r1-delta', 'fp-delta', {
    placement: 'summary',
    outcome: 'confirmed',
  });

  const head2Batch = [r1DeltaSummary, r1Alpha, r1BetaFailed, r1GammaPlanned, r1Alpha, r1BetaFailed];
  const projected2 = projectPostedFingerprintHistory({
    ...scope,
    complete: true,
    observations: head2Batch,
  });
  expect(projected2.status).toBe('projected');
  if (projected2.status !== 'projected') throw new Error('expected projected history');
  expect(projected2.history.fingerprints).toEqual(['fp-alpha']);

  // Head 2: fp-alpha (both occurrences) is suppressed to summary; fp-beta remains
  // eligible after definitive failure, and fp-gamma fills the slot freed by fp-alpha.
  const head2 = await runHead('b'.repeat(40), 2);
  expect(head2.headSha).not.toBe(head1.headSha);
  const plan2 = planReviewWithPostedFingerprints(
    head2,
    syntheticDiffContext(head2),
    projected2.history,
  );
  expect(plan2.payload.writes).toEqual([]);
  expect(plan2.payload.noiseBudget).toEqual({
    maxInlineComments: 2,
    evaluated: 5,
    inlineFindingIds: ['beta', 'gamma'],
    summaryFindingIds: ['alpha-first', 'alpha-dup', 'delta'],
  });
  expect(plan2.postedOnSuccess).toEqual(['fp-beta', 'fp-gamma']);
  expect(plan2.payload.summary.findings).toEqual({
    total: 5,
    inline: 2,
    summaryOnly: 3,
  });
  expect(plan2.payload.review.comments).toHaveLength(2);
  const summary2 = summaryOnlySection(plan2.payload.review.body);
  expect(summary2).toContain('Finding alpha-first fp-alpha');
  expect(summary2).toContain('Finding alpha-dup fp-alpha');
  expect(summary2).toContain('Finding delta fp-delta');
  // Planning does not mutate projected history.
  expect(projected2.history.fingerprints).toEqual(['fp-alpha']);

  // Record only the confirmed subset of head 2 inline posts (fp-beta); leave fp-gamma
  // planned. Reorder and duplicate receipts across heads 1 and 2.
  const r2Beta = receipt('r2-beta', 'fp-beta', { placement: 'inline', outcome: 'confirmed' });
  const r2GammaPlanned = receipt('r2-gamma', 'fp-gamma', {
    placement: 'inline',
    outcome: 'planned',
  });
  const head3Batch = [r2GammaPlanned, r2Beta, r1Alpha, r2Beta, r1BetaFailed, r1Alpha];
  const projected3 = projectPostedFingerprintHistory({
    ...scope,
    complete: true,
    observations: head3Batch,
  });
  expect(projected3.status).toBe('projected');
  if (projected3.status !== 'projected') throw new Error('expected projected history');
  expect(projected3.history.fingerprints).toEqual(['fp-beta', 'fp-alpha']);

  // Head 3: fp-alpha (both occurrences) and fp-beta are suppressed to summary;
  // fp-gamma and fp-delta fill the two inline slots.
  const head3 = await runHead('c'.repeat(40), 2);
  expect(head3.headSha).not.toBe(head2.headSha);
  const plan3 = planReviewWithPostedFingerprints(
    head3,
    syntheticDiffContext(head3),
    projected3.history,
  );
  expect(plan3.payload.writes).toEqual([]);
  expect(plan3.payload.noiseBudget).toEqual({
    maxInlineComments: 2,
    evaluated: 5,
    inlineFindingIds: ['gamma', 'delta'],
    summaryFindingIds: ['alpha-first', 'alpha-dup', 'beta'],
  });
  expect(plan3.postedOnSuccess).toEqual(['fp-gamma', 'fp-delta']);
  expect(plan3.payload.summary.findings).toEqual({
    total: 5,
    inline: 2,
    summaryOnly: 3,
  });
  expect(plan3.payload.review.comments).toHaveLength(2);
  const summary3 = summaryOnlySection(plan3.payload.review.body);
  expect(summary3).toContain('Finding alpha-first fp-alpha');
  expect(summary3).toContain('Finding alpha-dup fp-alpha');
  expect(summary3).toContain('Finding beta fp-beta');
  expect(projected3.history.fingerprints).toEqual(['fp-beta', 'fp-alpha']);

  // Missing diff context produces no inline posts and leaves history untouched.
  const unplanned = planReviewWithPostedFingerprints(head3, undefined, projected3.history);
  expect(unplanned.payload.writes).toEqual([]);
  expect(unplanned.postedOnSuccess).toEqual([]);
  expect(unplanned.payload.summary.findings).toEqual({
    total: 5,
    inline: 0,
    summaryOnly: 5,
  });
  expect(projected3.history.fingerprints).toEqual(['fp-beta', 'fp-alpha']);
});

it('blocks the handoff to the planner on incomplete, ambiguous, or conflicting observations', async () => {
  const confirmed = receipt('r1-alpha', 'fp-alpha', { placement: 'inline', outcome: 'confirmed' });

  const incomplete = projectPostedFingerprintHistory({
    ...scope,
    complete: false,
    observations: [confirmed],
  });
  expect(incomplete).toEqual({ status: 'blocked', reason: 'incomplete' });

  const ambiguous = projectPostedFingerprintHistory({
    ...scope,
    complete: true,
    observations: [
      confirmed,
      receipt('r2-beta', 'fp-beta', { placement: 'inline', outcome: 'ambiguous' }),
    ],
  });
  expect(ambiguous).toEqual({ status: 'blocked', reason: 'ambiguous' });

  const conflict = projectPostedFingerprintHistory({
    ...scope,
    complete: true,
    observations: [
      confirmed,
      receipt('r1-alpha', 'fp-beta', { placement: 'inline', outcome: 'confirmed' }),
    ],
  });
  expect(conflict).toEqual({ status: 'blocked', reason: 'conflict' });

  const mismatch = projectPostedFingerprintHistory({
    ...scope,
    complete: true,
    observations: [receipt('r-other-pr', 'fp-alpha', { pullRequestNumber: 8 })],
  });
  expect(mismatch).toEqual({ status: 'blocked', reason: 'invalid' });
});
