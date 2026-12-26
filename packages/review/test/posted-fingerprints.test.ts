import { expect, it } from 'vitest';
import { runMockReview } from '../src/pipeline.js';
import {
  applyNoiseBudget,
  planReviewWithPostedFingerprints,
  renderDryRunPayload,
} from '../src/publisher.js';
import { syntheticDiffContext } from './support/synthetic-diff-context.js';
import type { Finding } from '@ctr/core';

const identity = { algorithm: 'ctr-finding/v2', anchorCodec: 'typescript-5.9.3/ast-v1' };

async function previewResult() {
  const base = await runMockReview({
    tenantId: 'tenant',
    repository: 'sample/first',
    pullRequestNumber: 1,
    headSha: 'a'.repeat(40),
    files: [{ path: 'src/a.ts', content: 'export const run = (value: string) => eval(value);\n' }],
  });
  const finding: Finding = {
    ...base.findings[0]!,
    fingerprint: 'posted',
    severity: 'high',
    evidenceLevel: 'static_tool',
    confidence: 1,
  };
  const result = {
    ...base,
    fingerprintIdentity: identity,
    findings: [finding],
    policy: {
      ...base.policy,
      values: { ...base.policy.values, maxInlineComments: 1 },
      layers: [{ scope: 'repository' as const, version: 'preview-policy' }],
    },
  };
  const history = {
    tenantId: result.tenantId,
    repository: result.repository,
    pullRequestNumber: result.pullRequestNumber,
    fingerprintIdentity: identity,
    fingerprints: [finding.fingerprint],
  };
  return { result, history };
}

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
    findings: [
      { ...finding('old', nextBase.headSha), confidence: 0.99 },
      finding('new', nextBase.headSha),
    ],
    policy: { ...nextBase.policy, values: { ...nextBase.policy.values, maxInlineComments: 1 } },
  };
  // A caller cannot smuggle unscoped history into the public helpers, even at runtime.
  const unscoped = new Set(['old']);
  // @ts-expect-error Raw fingerprints are not part of the public budget API.
  expect(applyNoiseBudget(initial, syntheticDiffContext(initial), unscoped).inline).toHaveLength(1);
  expect(
    // @ts-expect-error Raw fingerprints are not part of the public renderer API.
    renderDryRunPayload(initial, syntheticDiffContext(initial), { postedFingerprints: unscoped })
      .review.comments,
  ).toHaveLength(1);

  const history = { ...empty, fingerprints: planned.postedOnSuccess };
  const withoutHistory = planReviewWithPostedFingerprints(next, syntheticDiffContext(next), empty);
  expect(withoutHistory.payload.noiseBudget.inlineFindingIds).toEqual(['old']);
  expect(withoutHistory.postedOnSuccess).toEqual(['old']);
  const later = planReviewWithPostedFingerprints(next, syntheticDiffContext(next), history);
  expect(later.payload.noiseBudget.inlineFindingIds).toEqual(['new']);
  expect(later.payload.noiseBudget.summaryFindingIds).toEqual(['old']);
  expect(later.postedOnSuccess).toEqual(['new']);
  expect(history.fingerprints).toEqual(['old']);
  // A prepared or failed publication must not alter caller history.
  expect(planReviewWithPostedFingerprints(next, undefined, history).postedOnSuccess).toEqual([]);
  const duplicate = {
    ...next,
    findings: [
      finding('new', next.headSha),
      { ...finding('new', next.headSha), id: 'duplicate' },
      finding('third', next.headSha),
    ],
    policy: { ...next.policy, values: { ...next.policy.values, maxInlineComments: 2 } },
  };
  const collapsed = planReviewWithPostedFingerprints(
    duplicate,
    syntheticDiffContext(duplicate),
    history,
  );
  expect(collapsed.payload.noiseBudget.inlineFindingIds).toEqual(['duplicate', 'third']);
  expect(collapsed.postedOnSuccess).toEqual(['new', 'third']);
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

it('rejects preview inputs that cannot be copied', async () => {
  const { result, history } = await previewResult();
  const uncopyableHistory = { ...history, callback: () => undefined };
  expect(() =>
    planReviewWithPostedFingerprints(result, syntheticDiffContext(result), uncopyableHistory),
  ).toThrow();
});

it('rejects matching invalid tenant IDs in the review and history', async () => {
  const { result, history } = await previewResult();
  for (const tenantId of ['', undefined, null, 42]) {
    expect(() =>
      planReviewWithPostedFingerprints(
        { ...result, tenantId: tenantId as string },
        syntheticDiffContext(result),
        { ...history, tenantId: tenantId as string },
      ),
    ).toThrow('invalid posted fingerprint history');
  }
  const { tenantId: _resultTenant, ...resultWithoutTenant } = result;
  const { tenantId: _historyTenant, ...historyWithoutTenant } = history;
  expect(() =>
    planReviewWithPostedFingerprints(
      resultWithoutTenant as typeof result,
      syntheticDiffContext(result),
      historyWithoutTenant as typeof history,
    ),
  ).toThrow('invalid posted fingerprint history');
});

it.each(['algorithm', 'anchorCodec'] as const)(
  'rejects matching invalid %s values in the review and history',
  async (field) => {
    const { result, history } = await previewResult();
    const context = syntheticDiffContext(result);
    for (const value of ['', undefined, null, true, 42]) {
      const fingerprintIdentity = { ...identity, [field]: value };
      expect(() =>
        planReviewWithPostedFingerprints({ ...result, fingerprintIdentity }, context, {
          ...history,
          fingerprintIdentity,
        }),
      ).toThrow('invalid posted fingerprint history');
    }
  },
);

it('copies plain preview data including suggestion maps', async () => {
  const { result, history } = await previewResult();
  Object.assign(result.findings[0]!, { file: 'status.txt', line: 1 });
  const context = syntheticDiffContext(result);
  const edit = { expected: 'synthetic line 1', replacement: 'approved' };
  const plan = planReviewWithPostedFingerprints(
    result,
    { ...context, suggestions: new Map([[0, edit]]) },
    { ...history, fingerprints: [] },
  );
  edit.replacement = 'changed';
  result.policy.values.maxInlineComments = 0;
  expect(plan.payload.policy.values.maxInlineComments).toBe(1);
  expect(plan.payload.review.comments[0]?.body).toContain('```suggestion\napproved\n```');
  expect(plan.postedOnSuccess).toEqual(['posted']);
});

it('rejects malformed plain history and findings', async () => {
  const { result, history } = await previewResult();
  const context = syntheticDiffContext(result);
  for (const fingerprints of [[''], [42], 'posted']) {
    expect(() =>
      planReviewWithPostedFingerprints(result, context, {
        ...history,
        fingerprints: fingerprints as string[],
      }),
    ).toThrow('invalid posted fingerprint history');
  }
  expect(() =>
    planReviewWithPostedFingerprints(result, context, {
      ...history,
      fingerprintIdentity: { ...identity, anchorCodec: 'other' },
    }),
  ).toThrow('invalid posted fingerprint history');
  expect(() =>
    planReviewWithPostedFingerprints(
      {
        ...result,
        findings: [{ ...result.findings[0]!, fingerprint: '' }],
      },
      context,
      history,
    ),
  ).toThrow('invalid posted fingerprint history');
});
