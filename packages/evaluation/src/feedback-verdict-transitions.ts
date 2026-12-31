import { CapturedFeedbackSignalSchema, type CapturedFeedbackSignal } from '@ctr/core';
import {
  FeedbackPrecisionError,
  scoreFeedbackPrecision,
  scoreFeedbackPrecisionSeries,
  type AgentFeedbackPrecision,
  type FeedbackFinding,
} from './feedback-precision.js';

export class FeedbackVerdictTransitionError extends Error {
  constructor(readonly reason: string) {
    super(`Feedback verdict transitions invalid_input: ${reason}`);
    this.name = 'FeedbackVerdictTransitionError';
  }
}

export type FeedbackVerdict = 'accepted' | 'rejected' | 'undetermined';

export interface FeedbackVerdictTransitionGroup {
  readonly from: FeedbackVerdict;
  readonly to: FeedbackVerdict;
  readonly findingIds: readonly string[];
}

export interface FeedbackVerdictTotals {
  readonly findings: number;
  readonly accepted: number;
  readonly rejected: number;
  readonly undetermined: number;
  /** accepted / (accepted + rejected); null when no finding has a verdict. */
  readonly precision: number | null;
}

export interface AgentFeedbackVerdictTransitions {
  readonly agentId: string;
  readonly previous: FeedbackVerdictTotals;
  readonly current: FeedbackVerdictTotals;
  readonly transitions: readonly FeedbackVerdictTransitionGroup[];
}

export interface FeedbackVerdictTransitionsReport {
  readonly previousAsOf: string;
  readonly currentAsOf: string;
  readonly agents: readonly AgentFeedbackVerdictTransitions[];
}

interface Instant {
  readonly seconds: number;
  readonly fraction: string;
}

interface TimedSignal {
  readonly signal: CapturedFeedbackSignal;
  readonly at: Instant;
}

const LIMIT = 100_000;
const RFC3339 = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/;

function parseInstant(value: string): Instant {
  const match = RFC3339.exec(value);
  const seconds = match === null ? Number.NaN : Date.parse(`${match[1]}${match[3]}`);
  if (!Number.isFinite(seconds)) throw new FeedbackPrecisionError('occurred_at');
  return { seconds, fraction: (match![2] ?? '').replace(/0+$/, '') };
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareInstants(a: Instant, b: Instant): number {
  return a.seconds - b.seconds || compareText(a.fraction, b.fraction);
}

function canonicalInstant(at: Instant): string {
  const whole = new Date(at.seconds).toISOString().replace(/\.\d{3}Z$/, '');
  return `${whole}${at.fraction ? `.${at.fraction}` : ''}Z`;
}

function verdictOf(score: AgentFeedbackPrecision): FeedbackVerdict {
  if (score.accepted === 1) return 'accepted';
  if (score.rejected === 1) return 'rejected';
  return 'undetermined';
}

function toTotals(score: AgentFeedbackPrecision): FeedbackVerdictTotals {
  return Object.freeze({
    findings: score.findings,
    accepted: score.accepted,
    rejected: score.rejected,
    undetermined: score.undetermined,
    precision: score.precision,
  });
}

function transitionKey(from: FeedbackVerdict, to: FeedbackVerdict): string {
  return `${from}\0${to}`;
}

/**
 * Offline account of which findings changed each agent's precision counts between
 * two distinct RFC 3339 as-of boundaries over a fixed, caller-trusted cohort.
 *
 * Reuses `scoreFeedbackPrecisionSeries` for the two boundary snapshots and
 * `scoreFeedbackPrecision` per finding after partitioning validated signals once
 * by `findingId`, preserving user-only verdicts, redelivery earliest-receipt
 * handling, neutral `override`, `reopen`, and deterministic tie-break semantics.
 *
 * Internal to `@ctr/evaluation`: does not select alert thresholds, publish, or
 * store feedback.
 */
export function reportFeedbackVerdictTransitions(
  findings: readonly FeedbackFinding[],
  signalInputs: readonly unknown[],
  boundaries: readonly [string, string],
): FeedbackVerdictTransitionsReport {
  if (!Array.isArray(findings) || !Array.isArray(signalInputs)) {
    throw new FeedbackVerdictTransitionError('request');
  }
  if (!Array.isArray(boundaries) || boundaries.length !== 2) {
    throw new FeedbackVerdictTransitionError('boundaries');
  }
  if (findings.length > LIMIT || signalInputs.length > LIMIT) {
    throw new FeedbackPrecisionError('too_many');
  }

  // Snapshot only the finding attribution fields so provenance never splits agent groups
  // and later signal getters cannot mutate validated inputs.
  const cleanFindings: FeedbackFinding[] = findings.map((input) => {
    if (input === null || typeof input !== 'object') {
      throw new FeedbackPrecisionError('finding');
    }
    return {
      findingId: input.findingId,
      reviewRunId: input.reviewRunId,
      agentId: input.agentId,
    };
  });
  const cleanSignals: CapturedFeedbackSignal[] = signalInputs.map((input) => {
    const parsed = CapturedFeedbackSignalSchema.safeParse(input);
    if (!parsed.success) throw new FeedbackPrecisionError('signal');
    return parsed.data;
  });

  // Validate the complete cohort, all signals (including past the second boundary),
  // and both boundaries, while obtaining the two authoritative agent snapshots.
  const series = scoreFeedbackPrecisionSeries(cleanFindings, cleanSignals, [], boundaries);
  const [firstAt, secondAt] = boundaries.map(parseInstant).sort(compareInstants) as [
    Instant,
    Instant,
  ];
  const previousAsOf = series.length > 0 ? series[0]!.asOf : canonicalInstant(firstAt);
  const currentAsOf = series.length > 0 ? series[1]!.asOf : canonicalInstant(secondAt);

  if (series.length === 0) {
    return Object.freeze({
      previousAsOf,
      currentAsOf,
      agents: Object.freeze([]),
    });
  }

  // Partition validated signals once by findingId so each finding is scored only
  // against its own signals instead of scanning the full list per finding.
  const signalsByFinding = new Map<string, TimedSignal[]>();
  for (const signal of cleanSignals) {
    let list = signalsByFinding.get(signal.findingId);
    if (list === undefined) {
      list = [];
      signalsByFinding.set(signal.findingId, list);
    }
    list.push({ signal, at: parseInstant(signal.occurredAt) });
  }

  const transitionsByAgent = new Map<
    string,
    Map<string, { from: FeedbackVerdict; to: FeedbackVerdict; findingIds: string[] }>
  >();

  for (const finding of cleanFindings) {
    const findingSignals = signalsByFinding.get(finding.findingId) ?? [];
    const prevSignals: CapturedFeedbackSignal[] = [];
    const currSignals: CapturedFeedbackSignal[] = [];
    for (const item of findingSignals) {
      if (compareInstants(item.at, secondAt) <= 0) {
        currSignals.push(item.signal);
        if (compareInstants(item.at, firstAt) <= 0) {
          prevSignals.push(item.signal);
        }
      }
    }

    const from = verdictOf(scoreFeedbackPrecision([finding], prevSignals)[0]!);
    const to = verdictOf(scoreFeedbackPrecision([finding], currSignals)[0]!);
    if (from === to) continue;

    let buckets = transitionsByAgent.get(finding.agentId);
    if (buckets === undefined) {
      buckets = new Map();
      transitionsByAgent.set(finding.agentId, buckets);
    }
    const key = transitionKey(from, to);
    let bucket = buckets.get(key);
    if (bucket === undefined) {
      bucket = { from, to, findingIds: [] };
      buckets.set(key, bucket);
    }
    bucket.findingIds.push(finding.findingId);
  }

  const agents: AgentFeedbackVerdictTransitions[] = [];
  for (let i = 0; i < series.length; i += 2) {
    const previous = series[i]!;
    const current = series[i + 1]!;
    const buckets = transitionsByAgent.get(previous.agentId);
    const transitions: FeedbackVerdictTransitionGroup[] =
      buckets === undefined
        ? []
        : [...buckets.values()]
            .sort((a, b) => compareText(a.from, b.from) || compareText(a.to, b.to))
            .map((bucket) =>
              Object.freeze({
                from: bucket.from,
                to: bucket.to,
                findingIds: Object.freeze([...bucket.findingIds].sort(compareText)),
              }),
            );

    agents.push(
      Object.freeze({
        agentId: previous.agentId,
        previous: toTotals(previous),
        current: toTotals(current),
        transitions: Object.freeze(transitions),
      }),
    );
  }

  return Object.freeze({
    previousAsOf,
    currentAsOf,
    agents: Object.freeze(agents),
  });
}
