import { expect, it } from 'vitest';
import {
  buildReviewRequest,
  definePromptFixtures,
  FixtureReviewGateway,
  MockProviderAdapter,
  planReviewWithPostedFingerprints,
  runMockReview,
  type ReviewFindingSpecs,
} from '../src/index.js';
import { projectPostedFingerprintHistory } from '../src/posted-fingerprint-history.js';
import type { PostedFingerprintReceiptObservation } from '../src/posted-fingerprint-history.js';
import { syntheticDiffContext } from './support/synthetic-diff-context.js';

const file = 'src/handlers.ts';
const firstHead = 'a'.repeat(40);
const nextHead = 'b'.repeat(40);
const identity = { algorithm: 'ctr-finding/v2', anchorCodec: 'typescript-5.9.3/ast-v1' };
const scope = {
  tenantId: 'tenant',
  repository: 'sample/handlers',
  pullRequestNumber: 19,
};

const firstContent = [
  'export function alpha() {',
  '  return eval("payload");',
  '}',
  '',
  'export function beta() {',
  '  return eval("payload");',
  '}',
  '',
].join('\n');
const nextContent = [
  'export function beta() {',
  '  return eval("payload");',
  '}',
  '',
  'export function alpha() {',
  '  return eval("payload");',
  '}',
  '',
].join('\n');

const finding = (line: number) => ({
  rule: 'security/no-eval',
  file,
  line,
  title: 'Avoid eval',
  body: 'Use a parser with an explicit input contract.',
  severity: 'high' as const,
  source: 'static_tool' as const,
  confidence: 0.9,
});

const fixtureText = (findings: ReviewFindingSpecs['findings']) => JSON.stringify({ findings });

const fixtures = definePromptFixtures([
  {
    request: buildReviewRequest([{ path: file, content: firstContent }]),
    fixture: {
      outcome: 'success',
      text: fixtureText([finding(6), finding(2)]),
      usage: { inputTokens: 12, outputTokens: 8 },
    },
  },
  {
    request: buildReviewRequest([{ path: file, content: nextContent }]),
    fixture: {
      outcome: 'success',
      text: fixtureText([finding(2), finding(6)]),
      usage: { inputTokens: 12, outputTokens: 8 },
    },
  },
]);

const gateway = () => new FixtureReviewGateway(new MockProviderAdapter({ fixtures }));
const oneInlineSlot = (result: Awaited<ReturnType<typeof runMockReview>>) => ({
  ...result,
  policy: {
    ...result.policy,
    values: {
      ...result.policy.values,
      minimumEvidenceLevel: 'model_inferred' as const,
      maxInlineComments: 1,
    },
  },
});

it('keeps confirmed inline suppression with its named source anchor as declarations trade positions', async () => {
  const first = await runMockReview(
    { ...scope, headSha: firstHead, files: [{ path: file, content: firstContent }] },
    gateway(),
  );
  expect(first.fingerprintIdentity).toEqual(identity);
  expect(first.findings).toHaveLength(2);
  const firstByLine = new Map(first.findings.map((item) => [item.line, item]));
  const alphaFirst = firstByLine.get(2);
  const betaFirst = firstByLine.get(6);
  expect(alphaFirst?.fingerprint).toMatch(/^[0-9a-f]{32}$/);
  expect(betaFirst?.fingerprint).toMatch(/^[0-9a-f]{32}$/);
  expect(alphaFirst?.fingerprint).not.toBe(betaFirst?.fingerprint);

  const firstPlan = planReviewWithPostedFingerprints(
    oneInlineSlot(first),
    syntheticDiffContext(first),
    {
      ...scope,
      fingerprintIdentity: identity,
      fingerprints: [],
    },
  );
  expect(firstPlan.payload.noiseBudget.inlineFindingIds).toHaveLength(1);
  expect(firstPlan.payload.noiseBudget.summaryFindingIds).toHaveLength(1);
  const postedId = firstPlan.payload.noiseBudget.inlineFindingIds[0];
  const posted = first.findings.find((item) => item.id === postedId);
  const summary = first.findings.find((item) => item.id !== postedId);
  expect(posted).toBeDefined();
  expect(summary).toBeDefined();
  if (!posted || !summary) throw new Error('expected one inline and one summary finding');

  const receipt: PostedFingerprintReceiptObservation = {
    receiptId: 'confirmed-inline',
    ...scope,
    ...identity,
    fingerprint: posted.fingerprint,
    placement: 'inline',
    outcome: 'confirmed',
  };
  const projected = projectPostedFingerprintHistory({
    ...scope,
    ...identity,
    complete: true,
    observations: [receipt, receipt],
  });
  expect(projected.status).toBe('projected');
  if (projected.status !== 'projected') throw new Error('expected projected receipt history');
  expect(projected.history.fingerprints).toEqual([posted.fingerprint]);

  const next = await runMockReview(
    { ...scope, headSha: nextHead, files: [{ path: file, content: nextContent }] },
    gateway(),
  );
  expect(next.fingerprintIdentity).toEqual(identity);
  expect(next.findings).toHaveLength(2);
  const nextByLine = new Map(next.findings.map((item) => [item.line, item]));
  const betaNext = nextByLine.get(2);
  const alphaNext = nextByLine.get(6);
  expect(alphaNext?.fingerprint).toBe(alphaFirst?.fingerprint);
  expect(betaNext?.fingerprint).toBe(betaFirst?.fingerprint);

  const nextPlan = planReviewWithPostedFingerprints(
    oneInlineSlot(next),
    syntheticDiffContext(next),
    projected.history,
  );
  expect(nextPlan.payload.noiseBudget.inlineFindingIds).toEqual([summary.id]);
  expect(nextPlan.payload.noiseBudget.summaryFindingIds).toEqual([posted.id]);
  expect(nextPlan.postedOnSuccess).toEqual([summary.fingerprint]);
  const summaryNext = next.findings.find((item) => item.id === summary.id);
  expect(summaryNext?.line).toBe(posted.line === 2 ? 2 : 6);
  expect(nextPlan.payload.review.comments[0]?.line).toBe(summaryNext?.line);
});
