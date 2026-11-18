import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Finding } from '@ctr/core';
import {
  renderDryRunPayload,
  runMockReview,
  type MockGatewayResponse,
  type ReviewInput,
  type ReviewModelGateway,
  type ReviewTelemetry,
} from '../src/index.js';

const headSha = 'a'.repeat(40);
const findingId = 'synthetic-advisory';
const input: ReviewInput = {
  tenantId: 'synthetic-tenant',
  repository: 'synthetic/repository',
  pullRequestNumber: 1,
  headSha,
  files: [],
};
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

function gateway(blocking = false): ReviewModelGateway {
  const finding: Finding = {
    id: findingId,
    fingerprint: findingId,
    agentId: 'synthetic-agent',
    title: 'Synthetic finding',
    body: 'Offline consensus regression fixture.',
    severity: blocking ? 'blocker' : 'low',
    evidenceLevel: 'static_tool',
    confidence: 1,
    file: 'synthetic.ts',
    line: 1,
    status: 'open',
    headSha,
  };
  return {
    async complete(): Promise<MockGatewayResponse> {
      return { findings: [finding], usage: { inputTokens: 0, outputTokens: 0 } };
    },
  };
}

function consensus(outcome: 'accepted' | 'rejected' | 'inconclusive') {
  return {
    findingId,
    outcome,
    actorType: 'agent' as const,
    actorId: 'synthetic-arbiter',
    occurredAt: '2026-01-01T00:00:00Z',
  };
}

function feedback(signal: 'resolve' | 'dismiss' | 'reopen') {
  return {
    findingId,
    signal,
    actorType: 'user' as const,
    actorId: 'synthetic-developer',
    occurredAt: '2026-01-01T00:00:00Z',
  };
}

function run(overrides: Partial<ReviewInput> = {}, blocking = false) {
  return runMockReview({ ...input, ...overrides }, gateway(blocking), telemetry);
}

describe('explicit consensus readiness (offline synthetic gateway)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('downgrades an advisory inconclusive consensus without inventing votes or a request', async () => {
    const control = await run();
    const result = await run({ consensusSignals: [consensus('inconclusive')] });
    expect(control.workflowState.state).toBe('approved_with_notes');
    expect(control.lifecycles[0]?.state).toBe('confirmed');
    expect(renderDryRunPayload(control).check.conclusion).toBe('success');

    expect(result.lifecycles[0]?.state).toBe('disputed');
    expect(result.workflowState).toMatchObject({
      state: 'disputed',
      blocking: true,
      requiresHuman: true,
    });
    const payload = renderDryRunPayload(result);
    expect(payload.summary).toMatchObject({
      workflowState: 'disputed',
      completion: 'awaiting_human',
      blocking: true,
      requiresHuman: true,
      checkConclusion: 'action_required',
      reviewEvent: 'COMMENT',
    });
    expect(payload.check.conclusion).toBe('action_required');
    expect(payload.review.body).toContain('disputed — human decision required');
    expect(payload.review.event).toBe('COMMENT');
    expect(payload.lifecycleEvents).toEqual([]);
    expect(payload.dryRun).toBe(true);
    expect(payload.writes).toEqual([]);
    expect(result.decision).toEqual(control.decision);
    expect(result.workflowState.reasons).toContain('explicit consensus was inconclusive');
    expect(result.workflowState.reasons).not.toContain('human review requested');
    expect(result.workflowState.reasons.join(' ')).not.toContain('model votes disagree');
    expect(result.decision.voteSummary.disagree).toBe(0);
  });

  it.each(['fail_closed', 'fail_open', 'fail_closed_for_mandatory'] as const)(
    'keeps an inconclusive consensus nonpassing under %s',
    async (failureMode) => {
      const result = await run({ failureMode, consensusSignals: [consensus('inconclusive')] });
      expect(renderDryRunPayload(result).check.conclusion).toBe('action_required');
    },
  );

  it.each([
    { outcomes: ['accepted'], state: 'confirmed', readiness: 'approved_with_notes', events: 1 },
    { outcomes: ['rejected'], state: 'rejected', readiness: 'approved_with_notes', events: 0 },
    { outcomes: ['inconclusive'], state: 'disputed', readiness: 'disputed', events: 0 },
    {
      outcomes: ['inconclusive', 'inconclusive'],
      state: 'disputed',
      readiness: 'disputed',
      events: 0,
    },
    {
      outcomes: ['inconclusive', 'accepted', 'accepted'],
      state: 'confirmed',
      readiness: 'disputed',
      events: 1,
    },
    {
      outcomes: ['inconclusive', 'rejected', 'rejected'],
      state: 'rejected',
      readiness: 'disputed',
      events: 0,
    },
    {
      outcomes: ['accepted', 'inconclusive', 'accepted', 'inconclusive'],
      state: 'disputed',
      readiness: 'disputed',
      events: 0,
    },
  ] as const)('preserves lifecycle and sticky readiness for $outcomes', async (scenario) => {
    const overrides = { consensusSignals: scenario.outcomes.map(consensus) };
    const first = await run(overrides);
    const repeated = await run(overrides);
    expect(first.lifecycles[0]?.state).toBe(scenario.state);
    expect(first.workflowState.state).toBe(scenario.readiness);
    expect(repeated.workflowState).toEqual(first.workflowState);
    expect(repeated.decision).toEqual(first.decision);
    expect(repeated.lifecycles).toEqual(first.lifecycles);
    const payload = renderDryRunPayload(first);
    expect(payload.lifecycleEvents).toHaveLength(scenario.events);
    expect(payload.check.conclusion).toBe(
      scenario.readiness === 'disputed' ? 'action_required' : 'success',
    );
    expect(payload.review.event).toBe('COMMENT');
  });

  it.each([
    { signals: ['resolve', 'resolve'], state: 'resolved' },
    { signals: ['dismiss', 'dismiss'], state: 'rejected' },
    { signals: ['resolve', 'reopen'], state: 'detected' },
    { signals: ['dismiss', 'reopen'], state: 'detected' },
  ] as const)('preserves the nonapproval signal through feedback $signals', async (scenario) => {
    const result = await run({
      consensusSignals: [consensus('inconclusive')],
      feedbackSignals: scenario.signals.map(feedback),
    });
    expect(result.lifecycles[0]?.state).toBe(scenario.state);
    expect(result.workflowState.state).toBe('disputed');
    expect(renderDryRunPayload(result).check.conclusion).toBe('action_required');
  });

  it.each(['failed', 'missing', 'skipped'] as const)(
    'preserves %s required-work precedence through consensus resolution',
    async (status) => {
      for (const outcome of ['inconclusive', 'accepted', 'rejected'] as const) {
        for (const requiredWork of [
          { specialists: [{ agentId: 'required-specialist', required: true, status }] },
          { mandatoryTools: [{ tool: 'typecheck', required: true, status }] },
        ]) {
          const control = await run(requiredWork);
          const result = await run({
            ...requiredWork,
            failureMode: 'fail_open',
            consensusSignals:
              outcome === 'inconclusive'
                ? [consensus(outcome)]
                : [consensus('inconclusive'), consensus(outcome)],
          });
          expect(result.workflowState).toEqual(control.workflowState);
          expect(result.workflowState.state).toBe(status === 'failed' ? 'failed' : 'incomplete');
          expect(renderDryRunPayload(result).check.conclusion).not.toBe('success');
        }
      }
    },
  );

  it.each(['inconclusive', 'accepted', 'rejected'] as const)(
    'preserves blocking findings and dissent after %s consensus',
    async (outcome) => {
      const consensusSignals = [consensus('inconclusive')];
      if (outcome !== 'inconclusive') consensusSignals.push(consensus(outcome));
      const blocked = await run({ consensusSignals }, true);
      const blockedControl = await run({}, true);
      const feedbackResolved = await run(
        { consensusSignals, feedbackSignals: [feedback('resolve')] },
        true,
      );
      expect(feedbackResolved.workflowState).toEqual(blockedControl.workflowState);
      expect(renderDryRunPayload(feedbackResolved).check.conclusion).toBe('failure');
      expect(blocked.workflowState).toEqual(blockedControl.workflowState);
      expect(blocked.workflowState.state).toBe('changes_requested');
      expect(renderDryRunPayload(blocked).check.conclusion).toBe('failure');
      expect(renderDryRunPayload(blocked).review.event).toBe('COMMENT');

      const votes = [{ findingId, agentId: 'synthetic-verifier', vote: 'disagree' as const }];
      const dissent = await run({ votes, consensusSignals });
      const dissentControl = await run({ votes });
      expect(dissent.workflowState).toEqual(dissentControl.workflowState);
      expect(dissent.workflowState.state).toBe('disputed');
      expect(dissent.decision).toEqual(dissentControl.decision);
      expect(renderDryRunPayload(dissent).check.conclusion).toBe('action_required');
    },
  );

  it('preserves explicit human-review precedence and rejects unknown consensus targets', async () => {
    const result = await run({
      humanReviewRequested: true,
      consensusSignals: [consensus('inconclusive')],
    });
    expect(result.workflowState.state).toBe('human_review');
    expect(result.workflowState.reasons).toEqual(['human review requested']);
    await expect(
      run({ consensusSignals: [{ ...consensus('inconclusive'), findingId: 'unknown' }] }),
    ).rejects.toThrow('consensus references unknown finding unknown');
  });
});
