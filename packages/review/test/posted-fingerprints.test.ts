import { expect, it } from 'vitest';
import { runMockReview } from '../src/pipeline.js';
import { planReviewWithPostedFingerprints } from '../src/publisher.js';
import { syntheticDiffContext } from './support/synthetic-diff-context.js';
import type { Finding } from '@ctr/core';

it('collapses posted fingerprints across pushes before spending the inline budget', async () => {
  const run = async (headSha: string) =>
    runMockReview({
      tenantId: 'tenant',
      repository: 'sample/repo',
      pullRequestNumber: 1,
      headSha,
      files: [{ path: 'src/a.ts', content: 'const a = 1;\n' }],
    });
  const first = await run('a'.repeat(40));
  const finding = (id: string, headSha: string): Finding => ({
    id,
    fingerprint: id,
    agentId: first.execution.agent.key,
    title: id,
    body: 'synthetic',
    severity: 'high',
    evidenceLevel: 'static_tool',
    confidence: 0.9,
    file: 'src/a.ts',
    line: 1,
    status: 'open',
    headSha,
  });
  const identity = { algorithm: 'test', anchorCodec: 'test' };
  const initial = {
    ...first,
    fingerprintIdentity: identity,
    findings: [finding('old', first.headSha)],
  };
  const empty = {
    tenantId: initial.tenantId,
    repository: initial.repository,
    pullRequestNumber: 1,
    fingerprintIdentity: identity,
    fingerprints: [],
  };
  const planned = planReviewWithPostedFingerprints(initial, syntheticDiffContext(initial), empty);
  expect(planned.postedOnSuccess).toEqual(['old']);
  const nextBase = await run('b'.repeat(40));
  const next = {
    ...nextBase,
    fingerprintIdentity: identity,
    findings: [finding('old', nextBase.headSha), finding('new', nextBase.headSha)],
    policy: { ...nextBase.policy, values: { ...nextBase.policy.values, maxInlineComments: 1 } },
  };
  const history = { ...empty, fingerprints: planned.postedOnSuccess };
  const later = planReviewWithPostedFingerprints(next, syntheticDiffContext(next), history);
  expect(later.payload.noiseBudget.inlineFindingIds).toEqual(['new']);
  expect(later.payload.noiseBudget.summaryFindingIds).toEqual(['old']);
  expect(later.postedOnSuccess).toEqual(['new']);
  expect(history.fingerprints).toEqual(['old']);
  // A prepared or failed publication must not alter caller history.
  expect(planReviewWithPostedFingerprints(next, undefined, history).postedOnSuccess).toEqual([]);
  const duplicate = {
    ...next,
    findings: [finding('new', next.headSha), { ...finding('new', next.headSha), id: 'duplicate' }],
  };
  const collapsed = planReviewWithPostedFingerprints(
    duplicate,
    syntheticDiffContext(duplicate),
    history,
  );
  expect(collapsed.postedOnSuccess).toEqual(['new']);
  expect(collapsed.payload.noiseBudget.summaryFindingIds).toEqual(['new']);
  expect(() =>
    planReviewWithPostedFingerprints(next, syntheticDiffContext(next), {
      ...history,
      pullRequestNumber: 2,
    }),
  ).toThrow();
  expect(() =>
    planReviewWithPostedFingerprints(next, syntheticDiffContext(next), {
      ...history,
      repository: 'other/repo',
    }),
  ).toThrow();

  expect(() =>
    planReviewWithPostedFingerprints(next, syntheticDiffContext(next), {
      ...history,
      tenantId: 'other',
    }),
  ).toThrow();
  expect(() =>
    planReviewWithPostedFingerprints(next, syntheticDiffContext(next), {
      ...history,
      fingerprintIdentity: { ...identity, algorithm: 'other' },
    }),
  ).toThrow();
  expect(() =>
    planReviewWithPostedFingerprints(
      { ...next, fingerprintIdentity: null },
      syntheticDiffContext(next),
      history,
    ),
  ).toThrow();
});
