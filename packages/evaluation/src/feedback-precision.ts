import {
  CapturedFeedbackSignalSchema,
  FEEDBACK_POLARITY,
  FindingSchema,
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

// Keep only the validated attribution fields, even when the caller supplies a full finding.
const FeedbackFindingSchema = FindingSchema.pick({ agentId: true }).extend({
  findingId: CapturedFeedbackSignalSchema.shape.findingId,
  reviewRunId: CapturedFeedbackSignalSchema.shape.reviewRunId,
});

interface Instant {
  /** Epoch milliseconds of the whole second. */
  readonly seconds: number;
  /** Fractional-second digits without trailing zeros; compares lexicographically. */
  readonly fraction: string;
}

const RFC3339 = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/;

/** One instant regardless of offset or fractional-second padding, at full precision. */
function instant(value: string): Instant {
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

function canonical(at: Instant): string {
  const whole = new Date(at.seconds).toISOString().replace(/\.\d{3}Z$/, '');
  return `${whole}${at.fraction ? `.${at.fraction}` : ''}Z`;
}

interface TimedSignal {
  readonly signal: CapturedFeedbackSignal;
  readonly at: Instant;
}

interface Verdict {
  readonly polarity: 'accepted' | 'rejected';
  readonly rank: number;
}

/**
 * Per-agent precision from developer feedback. Signals are ordered by occurredAt (as an
 * instant, whatever its serialization), then idempotency key. Each finding's verdict is
 * its latest remaining decisive signal: `reopen` withdraws only the thread-resolution
 * verdict (`resolve`), so an earlier reaction, applied suggestion or dismissal still
 * counts. `override` (a dismissed review) is recorded but not scored. Only `user`
 * signals count: app and system actors are recorded but are not developer judgement.
 * Signals must reference a known finding in the same review run.
 */
export function scoreFeedbackPrecision(
  findings: readonly FeedbackFinding[],
  signalInputs: readonly unknown[],
): AgentFeedbackPrecision[] {
  if (findings.length > LIMIT || signalInputs.length > LIMIT) {
    throw new FeedbackPrecisionError('too_many');
  }
  const byId = new Map<string, FeedbackFinding>();
  for (const input of findings) {
    const parsed = FeedbackFindingSchema.safeParse(input);
    if (!parsed.success) throw new FeedbackPrecisionError('finding');
    const finding = parsed.data;
    if (byId.has(finding.findingId)) throw new FeedbackPrecisionError('duplicate_finding');
    byId.set(finding.findingId, finding);
  }

  // GitHub webhook redeliveries can change their receipt time. All other sources
  // carry an immutable event or first-observation time as part of the signal identity.
  const seen = new Map<string, { identity: string; timed: TimedSignal }>();
  for (const input of signalInputs) {
    const parsed = CapturedFeedbackSignalSchema.safeParse(input);
    if (!parsed.success) throw new FeedbackPrecisionError('signal');
    const signal = parsed.data;
    const finding = byId.get(signal.findingId);
    if (finding === undefined) throw new FeedbackPrecisionError('unknown_finding');
    if (finding.reviewRunId !== signal.reviewRunId) {
      throw new FeedbackPrecisionError('review_run_mismatch');
    }
    const at = instant(signal.occurredAt);
    const usesReceiptTime =
      signal.source === 'github_review_thread' || signal.source === 'github_review';
    const identity = JSON.stringify({
      ...signal,
      occurredAt: usesReceiptTime ? undefined : canonical(at),
    });
    const previous = seen.get(signal.idempotencyKey);
    if (previous !== undefined) {
      if (previous.identity !== identity) throw new FeedbackPrecisionError('idempotency_conflict');
      if (compareInstants(at, previous.timed.at) < 0) previous.timed = { signal, at };
      continue;
    }
    seen.set(signal.idempotencyKey, { identity, timed: { signal, at } });
  }
  const signals = [...seen.values()]
    .map((entry) => entry.timed)
    .filter(({ signal }) => signal.actorType === 'user');

  // Equal instants fall back to the idempotency key: deterministic, but the order
  // between sources at the same instant is arbitrary (e.g. reaction before delivery).
  signals.sort(
    (a, b) =>
      compareInstants(a.at, b.at) || compareText(a.signal.idempotencyKey, b.signal.idempotencyKey),
  );
  // Thread resolution is a reversible chain; every other decisive signal stands.
  const resolutions = new Map<string, Verdict>();
  const others = new Map<string, Verdict>();
  signals.forEach(({ signal }, rank) => {
    const polarity = FEEDBACK_POLARITY[signal.kind];
    if (polarity === 'neutral') return;
    if (polarity === 'cleared') resolutions.delete(signal.findingId);
    else
      (signal.kind === 'resolve' ? resolutions : others).set(signal.findingId, { polarity, rank });
  });
  const verdictFor = (findingId: string) => {
    const resolution = resolutions.get(findingId);
    const other = others.get(findingId);
    if (resolution === undefined) return other?.polarity;
    if (other === undefined) return resolution.polarity;
    return (resolution.rank > other.rank ? resolution : other).polarity;
  };

  const agents = new Map<string, { findings: number; accepted: number; rejected: number }>();
  for (const finding of byId.values()) {
    const totals = agents.get(finding.agentId) ?? { findings: 0, accepted: 0, rejected: 0 };
    totals.findings++;
    const verdict = verdictFor(finding.findingId);
    if (verdict !== undefined) totals[verdict]++;
    agents.set(finding.agentId, totals);
  }
  return [...agents.entries()]
    .sort(([a], [b]) => compareText(a, b))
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

/** Trusted run dimensions; absent fields are represented by null in the series. */
export interface FeedbackRunMetadata {
  readonly reviewRunId: string;
  readonly preset?: string | null;
}

/** Trusted model provenance for an individual finding, associated with its run. */
export interface FeedbackFindingProvenance {
  readonly reviewRunId: string;
  readonly provider?: string | null;
  readonly model?: string | null;
  readonly modelRevision?: string | null;
}

export interface FeedbackSeriesFinding extends FeedbackFinding {
  readonly modelProvenance?: FeedbackFindingProvenance | null;
}

export interface FeedbackPrecisionSeriesPoint extends AgentFeedbackPrecision {
  readonly asOf: string;
  readonly preset: string | null;
  readonly provider: string | null;
  readonly model: string | null;
  readonly modelRevision: string | null;
}

function invalidDimension(value: unknown): boolean {
  return (
    value !== null &&
    value !== undefined &&
    (typeof value !== 'string' || value.length === 0 || value.length > 128)
  );
}

/** Snapshots over the supplied finding cohort, inclusive of each observation instant. */
export function scoreFeedbackPrecisionSeries(
  findings: readonly FeedbackSeriesFinding[],
  signalInputs: readonly unknown[],
  runInputs: readonly FeedbackRunMetadata[],
  boundaries: readonly string[],
): FeedbackPrecisionSeriesPoint[] {
  if (
    findings.length > LIMIT ||
    signalInputs.length > LIMIT ||
    runInputs.length > LIMIT ||
    boundaries.length > LIMIT ||
    (findings.length + signalInputs.length) * boundaries.length > 1_000_000
  ) {
    throw new FeedbackPrecisionError('too_many');
  }
  // Snapshot validated fields before processing signals, including later observations.
  const cleanFindings: (FeedbackFinding & {
    modelProvenance: {
      provider: string | null;
      model: string | null;
      modelRevision: string | null;
    } | null;
  })[] = [];
  for (let index = 0; index < findings.length; index++) {
    if (!(index in findings)) throw new FeedbackPrecisionError('finding');
    const finding = findings[index]!;
    const parsed = FeedbackFindingSchema.safeParse(finding);
    if (!parsed.success) throw new FeedbackPrecisionError('finding');
    const provenance = finding.modelProvenance;
    let cleanProvenance: (typeof cleanFindings)[number]['modelProvenance'] = null;
    if (provenance !== null && provenance !== undefined) {
      const provenanceRunId = provenance.reviewRunId;
      const provider = provenance.provider;
      const model = provenance.model;
      const modelRevision = provenance.modelRevision;
      if (
        typeof provenance !== 'object' ||
        provenanceRunId !== parsed.data.reviewRunId ||
        [provider, model, modelRevision].some(invalidDimension)
      ) {
        throw new FeedbackPrecisionError('provenance');
      }
      cleanProvenance = {
        provider: provider ?? null,
        model: model ?? null,
        modelRevision: modelRevision ?? null,
      };
    }
    cleanFindings.push({
      ...parsed.data,
      modelProvenance: cleanProvenance,
    });
  }
  const cleanSignals: CapturedFeedbackSignal[] = [];
  for (let index = 0; index < signalInputs.length; index++) {
    if (!(index in signalInputs)) throw new FeedbackPrecisionError('signal');
    const input = signalInputs[index];
    const parsed = CapturedFeedbackSignalSchema.safeParse(input);
    if (!parsed.success) throw new FeedbackPrecisionError('signal');
    cleanSignals.push(parsed.data);
  }
  scoreFeedbackPrecision(cleanFindings, cleanSignals);
  const knownRuns = new Set(cleanFindings.map((finding) => finding.reviewRunId));
  const runs = new Map<string, Omit<FeedbackRunMetadata, 'reviewRunId'>>();
  for (let index = 0; index < runInputs.length; index++) {
    if (!(index in runInputs)) throw new FeedbackPrecisionError('run');
    const input = runInputs[index];
    const reviewRunId = input?.reviewRunId;
    const parsedRunId = CapturedFeedbackSignalSchema.shape.reviewRunId.safeParse(reviewRunId);
    if (input === null || typeof input !== 'object' || !parsedRunId.success) {
      throw new FeedbackPrecisionError('run');
    }
    const capturedRunId = parsedRunId.data;
    const { preset } = input;
    if (!knownRuns.has(capturedRunId)) throw new FeedbackPrecisionError('unknown_run');
    if (runs.has(capturedRunId)) throw new FeedbackPrecisionError('duplicate_run');
    if (invalidDimension(preset)) throw new FeedbackPrecisionError('run');
    runs.set(capturedRunId, { preset: preset ?? null });
  }
  const observations: { at: Instant; asOf: string }[] = [];
  for (let index = 0; index < boundaries.length; index++) {
    if (!(index in boundaries)) throw new FeedbackPrecisionError('boundary');
    const boundary = boundaries[index]!;
    if (!CapturedFeedbackSignalSchema.shape.occurredAt.safeParse(boundary).success) {
      throw new FeedbackPrecisionError('boundary');
    }
    const at = instant(boundary);
    observations.push({ at, asOf: canonical(at) });
  }
  observations.sort((a, b) => compareInstants(a.at, b.at));
  for (let i = 1; i < observations.length; i++) {
    if (compareInstants(observations[i - 1]!.at, observations[i]!.at) === 0) {
      throw new FeedbackPrecisionError('duplicate_boundary');
    }
  }
  const groups = new Map<
    string,
    {
      dimensions: {
        agentId: string;
        preset: string | null;
        provider: string | null;
        model: string | null;
        modelRevision: string | null;
      };
      findings: FeedbackFinding[];
      signals: TimedSignal[];
    }
  >();
  const byFinding = new Map<string, NonNullable<ReturnType<typeof groups.get>>>();
  for (const finding of cleanFindings) {
    const run = runs.get(finding.reviewRunId);
    const provenance = finding.modelProvenance;
    const dimensions = {
      agentId: finding.agentId,
      preset: run?.preset ?? null,
      provider: provenance?.provider ?? null,
      model: provenance?.model ?? null,
      modelRevision: provenance?.modelRevision ?? null,
    };
    const key = JSON.stringify([
      dimensions.agentId,
      dimensions.preset,
      dimensions.provider,
      dimensions.model,
      dimensions.modelRevision,
    ]);
    let group = groups.get(key);
    if (group === undefined) {
      group = { dimensions, findings: [], signals: [] };
      groups.set(key, group);
    }
    group.findings.push(finding);
    byFinding.set(finding.findingId, group);
  }
  for (const signal of cleanSignals) {
    byFinding.get(signal.findingId)!.signals.push({ signal, at: instant(signal.occurredAt) });
  }
  const ordered = [...groups.values()].sort((a, b) => {
    const x = a.dimensions;
    const y = b.dimensions;
    for (const key of ['agentId', 'preset', 'provider', 'model', 'modelRevision'] as const) {
      const left = x[key];
      const right = y[key];
      if (left === right) continue;
      if (left === null) return -1;
      if (right === null) return 1;
      return compareText(left, right);
    }
    return 0;
  });
  return ordered.flatMap(({ dimensions, findings: groupFindings, signals }) =>
    observations.map(({ at, asOf }) =>
      Object.freeze({
        ...scoreFeedbackPrecision(
          groupFindings,
          signals.filter((item) => compareInstants(item.at, at) <= 0).map((item) => item.signal),
        )[0]!,
        ...dimensions,
        asOf,
      }),
    ),
  );
}
