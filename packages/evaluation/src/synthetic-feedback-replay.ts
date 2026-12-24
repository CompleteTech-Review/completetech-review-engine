import type { CapturedFeedbackSignal } from '@ctr/core';
import { scoreFeedbackPrecision } from './feedback-precision.js';

const priorNoise = {
  findingId: 'synthetic-prior-noise',
  reviewRunId: 'synthetic-prior-review',
  agentId: 'synthetic-agent-a',
  fingerprint: 'synthetic-noise-fingerprint',
};

const priorSignal = {
  findingId: priorNoise.findingId,
  reviewRunId: priorNoise.reviewRunId,
  kind: 'thumbs_down',
  source: 'github_reaction',
  actorType: 'user',
  actorId: 'synthetic-reviewer',
  occurredAt: '2026-01-01T09:00:00.000Z',
  idempotencyKey: 'synthetic-reaction-down',
} satisfies CapturedFeedbackSignal;

const holdout = [
  {
    findingId: 'synthetic-repeat-noise',
    agentId: priorNoise.agentId,
    fingerprint: priorNoise.fingerprint,
    expectedFinding: false,
  },
  {
    findingId: 'synthetic-other-agent',
    agentId: 'synthetic-agent-b',
    fingerprint: priorNoise.fingerprint,
    expectedFinding: true,
  },
  {
    findingId: 'synthetic-other-fingerprint',
    agentId: priorNoise.agentId,
    fingerprint: 'synthetic-valid-fingerprint',
    expectedFinding: true,
  },
  {
    findingId: 'synthetic-unrelated-noise',
    agentId: priorNoise.agentId,
    fingerprint: 'synthetic-unrelated-fingerprint',
    expectedFinding: false,
  },
];

export function scoreHoldout(
  findings: readonly { expectedFinding: boolean; simulatedExclusion: string | null }[],
) {
  let truePositives = 0;
  let falsePositives = 0;
  let falseNegatives = 0;

  for (const { expectedFinding, simulatedExclusion } of findings) {
    if (expectedFinding) {
      if (simulatedExclusion === null) truePositives++;
      else falseNegatives++;
    } else if (simulatedExclusion === null) {
      falsePositives++;
    }
  }

  const observed = truePositives + falsePositives;
  const expected = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: observed > 0 ? truePositives / observed : null,
    recall: expected > 0 ? truePositives / expected : null,
  };
}

type ExpiryStatus = 'pending' | 'active' | 'expired';

/** Compare historical feedback precision with labeled holdout metrics at fixed expiry boundaries. */
export function runSyntheticFeedbackReplay() {
  const priorAccepted = {
    findingId: 'synthetic-prior-accepted',
    reviewRunId: priorNoise.reviewRunId,
    agentId: priorNoise.agentId,
  };
  const acceptedSignal = {
    ...priorSignal,
    findingId: priorAccepted.findingId,
    kind: 'thumbs_up',
    idempotencyKey: 'synthetic-reaction-up',
  } satisfies CapturedFeedbackSignal;
  const historicalPrecision = scoreFeedbackPrecision(
    [priorNoise, priorAccepted],
    [priorSignal, acceptedSignal],
  );

  // Model one preselected record tied to the specific historical reaction and finding.
  const audit = {
    recordId: 'synthetic-expiry-1',
    ...priorNoise,
    feedbackKey: priorSignal.idempotencyKey,
    occurredAt: priorSignal.occurredAt,
    startsAt: '2026-01-01T10:00:00.000Z',
    expiresAt: '2026-01-02T10:00:00.000Z',
  };
  const startsAt = Date.parse(audit.startsAt);
  const expiresAt = Date.parse(audit.expiresAt);
  if (!(Date.parse(audit.occurredAt) <= startsAt && startsAt < expiresAt)) {
    throw new Error('Invalid synthetic feedback replay window');
  }
  const snapshots = [startsAt - 1, startsAt, expiresAt - 1, expiresAt].map((at) => {
    const status: ExpiryStatus = at < startsAt ? 'pending' : at < expiresAt ? 'active' : 'expired';

    const findings = holdout.map(({ findingId, agentId, fingerprint, expectedFinding }) => ({
      findingId,
      agentId,
      fingerprint,
      expectedFinding,
      simulatedExclusion:
        status === 'active' && agentId === audit.agentId && fingerprint === audit.fingerprint
          ? audit.recordId
          : null,
    }));

    return {
      asOf: new Date(at).toISOString(),
      status,
      findings,
      metrics: scoreHoldout(findings),
    };
  });

  return {
    profile: 'synthetic-feedback-replay-v1' as const,
    historicalPrecision,
    audit,
    baseline: scoreHoldout(
      holdout.map(({ expectedFinding }) => ({ expectedFinding, simulatedExclusion: null })),
    ),
    snapshots,
  };
}
