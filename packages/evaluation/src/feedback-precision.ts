import {
  CapturedFeedbackSignalSchema,
  FEEDBACK_POLARITY,
  type CapturedFeedbackSignal,
} from '@ctr/core';

export class FeedbackPrecisionError extends Error {
  constructor(readonly reason: string) {
    super(`Feedback precision invalid_input: ${reason}`);
    this.name = 'FeedbackPrecisionError';
  }
}

/** A published finding and the agent that produced it. */
export interface FeedbackFinding {
  readonly findingId: string;
  readonly reviewRunId: string;
  readonly agentId: string;
}

export interface AgentFeedbackPrecision {
  readonly agentId: string;
  readonly findings: number;
  readonly accepted: number;
  readonly rejected: number;
  readonly undetermined: number;
  /** accepted / (accepted + rejected); null when no finding has a verdict. */
  readonly precision: number | null;
}

const LIMIT = 100_000;

/**
 * Per-agent precision from developer feedback. Each finding's verdict is its latest
 * decisive signal (ordered by occurredAt, then idempotency key); `reopen` clears the
 * verdict. Only `user` signals count: app and system actors are recorded but are not
 * developer judgement. Signals must reference a known finding in the same review run.
 */
export function scoreFeedbackPrecision(
  findings: readonly FeedbackFinding[],
  signalInputs: readonly unknown[],
): AgentFeedbackPrecision[] {
  if (findings.length > LIMIT || signalInputs.length > LIMIT) {
    throw new FeedbackPrecisionError('too_many');
  }
  const byId = new Map<string, FeedbackFinding>();
  for (const finding of findings) {
    if (!finding.findingId || !finding.reviewRunId || !finding.agentId) {
      throw new FeedbackPrecisionError('finding');
    }
    if (byId.has(finding.findingId)) throw new FeedbackPrecisionError('duplicate_finding');
    byId.set(finding.findingId, finding);
  }

  // GitHub webhook redeliveries can change their receipt time. All other sources
  // carry an immutable event time as part of the signal identity.
  const seen = new Map<string, { identity: string; signal: CapturedFeedbackSignal }>();
  for (const input of signalInputs) {
    const parsed = CapturedFeedbackSignalSchema.safeParse(input);
    if (!parsed.success) throw new FeedbackPrecisionError('signal');
    const signal = parsed.data;
    const finding = byId.get(signal.findingId);
    if (finding === undefined) throw new FeedbackPrecisionError('unknown_finding');
    if (finding.reviewRunId !== signal.reviewRunId) {
      throw new FeedbackPrecisionError('review_run_mismatch');
    }
    const usesReceiptTime =
      signal.source === 'github_review_thread' || signal.source === 'github_review';
    const identity = JSON.stringify(
      usesReceiptTime ? { ...signal, occurredAt: undefined } : signal,
    );
    const previous = seen.get(signal.idempotencyKey);
    if (previous !== undefined) {
      if (previous.identity !== identity) throw new FeedbackPrecisionError('idempotency_conflict');
      if (Date.parse(signal.occurredAt) < Date.parse(previous.signal.occurredAt)) {
        previous.signal = signal;
      }
      continue;
    }
    seen.set(signal.idempotencyKey, { identity, signal });
  }
  const signals = [...seen.values()]
    .map((entry) => entry.signal)
    .filter((signal) => signal.actorType === 'user');

  signals.sort(
    (a, b) =>
      Date.parse(a.occurredAt) - Date.parse(b.occurredAt) ||
      (a.idempotencyKey < b.idempotencyKey ? -1 : a.idempotencyKey > b.idempotencyKey ? 1 : 0),
  );
  const verdicts = new Map<string, 'accepted' | 'rejected'>();
  for (const signal of signals) {
    const polarity = FEEDBACK_POLARITY[signal.kind];
    if (polarity === 'cleared') verdicts.delete(signal.findingId);
    else verdicts.set(signal.findingId, polarity);
  }

  const agents = new Map<string, { findings: number; accepted: number; rejected: number }>();
  for (const finding of byId.values()) {
    const totals = agents.get(finding.agentId) ?? { findings: 0, accepted: 0, rejected: 0 };
    totals.findings++;
    const verdict = verdicts.get(finding.findingId);
    if (verdict !== undefined) totals[verdict]++;
    agents.set(finding.agentId, totals);
  }
  return [...agents.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([agentId, totals]) =>
      Object.freeze({
        agentId,
        findings: totals.findings,
        accepted: totals.accepted,
        rejected: totals.rejected,
        undetermined: totals.findings - totals.accepted - totals.rejected,
        precision:
          totals.accepted + totals.rejected
            ? totals.accepted / (totals.accepted + totals.rejected)
            : null,
      }),
    );
}
