import { readFileSync } from 'node:fs';
import type { Finding, ModelVote } from '@ctr/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  arbitrateOfflineFinding,
  renderDryRunPayload,
  runMockReview,
  type OfflineArbitrationDecision,
  type ReviewConsensusSignal,
  type ReviewInput,
  type ReviewModelGateway,
  type ReviewTelemetry,
} from '../src/index.js';

const headSha = 'a'.repeat(40);
const findingId = 'synthetic-subtotal';
const actorId = 'synthetic-arbiter';
const finding: Finding = {
  id: findingId,
  fingerprint: findingId,
  agentId: 'synthetic-producer',
  title: 'Subtotal adds the quantity',
  body: 'Two items costing 50 cents each should total 100 cents.',
  severity: 'blocker',
  evidenceLevel: 'test_reproduced',
  confidence: 1,
  file: 'subtotal.ts',
  line: 1,
  status: 'open',
  headSha,
};
const advisory = { ...finding, severity: 'low', evidenceLevel: 'static_tool' } satisfies Finding;
const votes: readonly ModelVote[] = [
  { findingId, agentId: 'synthetic-producer', vote: 'agree' },
  { findingId, agentId: 'synthetic-reviewer-a', vote: 'disagree' },
  { findingId, agentId: 'synthetic-reviewer-b', vote: 'disagree' },
];
const telemetry: ReviewTelemetry = {
  startSpan: () => ({
    setAttribute() {},
    setStatus() {},
    recordException() {},
    end() {},
  }),
  recordCounter() {},
  recordHistogram() {},
  log() {},
};

function runFixture(suppliedFindings: Finding[], overrides: Partial<ReviewInput> = {}) {
  const gateway: ReviewModelGateway = {
    async complete() {
      return { findings: suppliedFindings, usage: { inputTokens: 0, outputTokens: 0 } };
    },
  };
  return runMockReview(
    {
      tenantId: 'synthetic-tenant',
      repository: 'synthetic/subtotals',
      pullRequestNumber: 1,
      headSha,
      files: [
        {
          path: finding.file,
          content:
            'export const subtotal = (cents: number, quantity: number) => cents + quantity;\n',
        },
      ],
      votes,
      ...overrides,
    },
    gateway,
    telemetry,
  );
}

function toConsensusSignal(decision: OfflineArbitrationDecision): ReviewConsensusSignal {
  if (decision.outcome === 'not_disputed') {
    throw new Error('Expected arbitration of a disputed fixture');
  }
  return {
    findingId: decision.findingId,
    outcome: decision.consensusOutcome,
    actorType: 'system',
    actorId,
    reason: decision.reason,
  };
}

it('exports offline arbitration alongside the mock review APIs in the built package', async () => {
  const review = await import('../dist/index.js');

  expect(review).toMatchObject({
    arbitrateOfflineFinding: expect.any(Function),
    runMockReview: expect.any(Function),
    runObservedMockReview: expect.any(Function),
    executeObservedMockStage: expect.any(Function),
    consumeSharedPrContext: expect.any(Function),
    MockReviewPublisher: expect.any(Function),
  });
});

describe('offline arbitration through the mock review entrypoint', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('retains an independently reproduced blocker in the presence of dissent', async () => {
    const decision = arbitrateOfflineFinding({
      finding,
      producerVendor: 'synthetic-vendor-a',
      votes,
      verifier: {
        findingId,
        headSha,
        agentId: 'synthetic-verifier',
        vendor: 'synthetic-vendor-b',
        tier: 'verifier',
        verdict: 'confirmed',
        evidenceLevel: 'test_reproduced',
        evidenceRef: 'synthetic-subtotal-test',
      },
    });
    expect(decision).toMatchObject({
      outcome: 'veto',
      consensusOutcome: 'accepted',
      reason: 'reproduced_blocker',
      verifier: { evidenceRef: 'synthetic-subtotal-test' },
    });

    const control = await runFixture([finding]);
    const result = await runFixture([finding], { consensusSignals: [toConsensusSignal(decision)] });
    expect(control.lifecycles[0]?.state).toBe('disputed');
    expect(result.lifecycles[0]?.state).toBe('confirmed');
    expect(result.lifecycles[0]?.events.at(-1)).toMatchObject({
      findingId,
      fromState: 'disputed',
      toState: 'confirmed',
      actorId,
      reason: 'reproduced_blocker',
    });
    expect(result.findings).toEqual([finding]);
    expect(result.decision).toEqual(control.decision);
    expect(result.workflowState).toEqual(control.workflowState);
    expect(result.workflowState.state).toBe('changes_requested');
    expect(renderDryRunPayload(result)).toMatchObject({
      dryRun: true,
      check: { conclusion: 'failure', head_sha: headSha },
      review: { event: 'COMMENT', commit_id: headSha },
      writes: [],
    });
  });

  it('keeps unresolved advisory disagreement available for human review', async () => {
    const decision = arbitrateOfflineFinding({
      finding: advisory,
      producerVendor: 'synthetic-vendor-a',
      votes,
    });
    expect(decision).toMatchObject({ outcome: 'human_review', consensusOutcome: 'inconclusive' });

    const result = await runFixture([advisory], {
      consensusSignals: [toConsensusSignal(decision)],
    });
    expect(result.lifecycles[0]?.state).toBe('disputed');
    expect(result.decision.voteSummary).toMatchObject({ agree: 1, disagree: 2 });
    expect(renderDryRunPayload(result)).toMatchObject({
      dryRun: true,
      summary: { workflowState: 'disputed', completion: 'awaiting_human', requiresHuman: true },
      check: { conclusion: 'action_required' },
      review: { event: 'COMMENT' },
      lifecycleEvents: [],
      writes: [],
    });
  });

  it('documents that a blocker takes precedence while an advisory stays disputed', async () => {
    const advisoryId = 'synthetic-unit-price-name';
    const separateAdvisory: Finding = {
      ...advisory,
      id: advisoryId,
      fingerprint: advisoryId,
      title: 'Subtotal parameter name omits the unit',
      body: 'Include the unit in the price parameter name.',
    };
    const advisoryVotes = votes.map((vote) => ({ ...vote, findingId: advisoryId }));
    const decision = arbitrateOfflineFinding({
      finding: separateAdvisory,
      producerVendor: 'synthetic-vendor-a',
      votes: advisoryVotes,
    });
    const result = await runFixture([separateAdvisory, finding], {
      votes: advisoryVotes,
      consensusSignals: [toConsensusSignal(decision)],
    });
    expect(result.lifecycles.find((lifecycle) => lifecycle.findingId === advisoryId)?.state).toBe(
      'disputed',
    );
    const payload = renderDryRunPayload(result);
    expect(payload).toMatchObject({
      summary: { workflowState: 'changes_requested' },
      check: { conclusion: 'failure' },
      review: { event: 'COMMENT' },
      writes: [],
    });

    const guide = readFileSync(
      new URL('../../../docs/architecture/offline-finding-arbitration.md', import.meta.url),
      'utf8',
    );
    const outcomeRow = `| Blocking finding takes precedence over advisory dissent | \`${payload.summary.workflowState}\` | \`${payload.check.conclusion}\` |`;
    expect(guide.replaceAll(/ +\|/g, ' |')).toContain(outcomeRow);
  });

  it('preserves the required-work gate when arbitration calls for human review', async () => {
    const decision = arbitrateOfflineFinding({
      finding: advisory,
      producerVendor: 'synthetic-vendor-a',
      votes,
    });
    const result = await runFixture([advisory], {
      consensusSignals: [toConsensusSignal(decision)],
      mandatoryTools: [{ tool: 'synthetic-subtotal-check', status: 'missing', required: true }],
      failureMode: 'fail_open',
    });
    expect(renderDryRunPayload(result)).toMatchObject({
      effectiveFailureMode: 'fail_closed',
      summary: { workflowState: 'incomplete', completion: 'incomplete', blocking: true },
      check: { conclusion: 'action_required' },
      review: { event: 'COMMENT' },
      writes: [],
    });
  });
});
