import { CapturedFeedbackSignalSchema, type CapturedFeedbackSignal } from '@ctr/core';
import {
  acceptanceDrop,
  type AcceptanceDropCandidate,
  type AcceptanceDropOptions,
} from './acceptance-drop.js';
import {
  scoreFeedbackPrecision,
  scoreFeedbackPrecisionSeries,
  type AgentFeedbackPrecision,
  type FeedbackFinding,
  type FeedbackRunMetadata,
  type FeedbackSeriesFinding,
} from './feedback-precision.js';

export class FeedbackAlertError extends Error {
  constructor(readonly reason: string) {
    super(`Feedback alert invalid_input: ${reason}`);
    this.name = 'FeedbackAlertError';
  }
}

/** A series finding bound to the tenant that owns it. */
export interface FeedbackAlertFinding extends FeedbackSeriesFinding {
  readonly tenantId: string;
}

/** Trusted run metadata bound to the tenant that owns it. */
export interface FeedbackAlertRun extends FeedbackRunMetadata {
  readonly tenantId: string;
}

export interface FeedbackAlertRequest {
  /** Caller-authorized tenant scope. Every finding and run must belong to this tenant. */
  readonly tenantId: string;
  readonly findings: readonly FeedbackAlertFinding[];
  readonly signals: readonly unknown[];
  readonly runs: readonly FeedbackAlertRun[];
  /** Exactly two distinct RFC 3339 observation boundaries (order-independent). */
  readonly boundaries: readonly [string, string];
  readonly options: AcceptanceDropOptions;
}

export interface FeedbackAlertResult {
  readonly tenantId: string;
  readonly previousAsOf: string;
  readonly currentAsOf: string;
  readonly candidates: readonly AcceptanceDropCandidate[];
}

interface Instant {
  readonly seconds: number;
  readonly fraction: string;
}

type Verdict = 'accepted' | 'rejected' | 'undetermined';

const RFC3339 = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/;

function parseInstant(value: string): Instant {
  const match = RFC3339.exec(value);
  const seconds = match === null ? Number.NaN : Date.parse(`${match[1]}${match[3]}`);
  if (!Number.isFinite(seconds)) throw new FeedbackAlertError('boundary');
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

function groupKey(
  agentId: string,
  preset: string | null,
  provider: string | null,
  model: string | null,
  modelRevision: string | null,
): string {
  return JSON.stringify([agentId, preset, provider, model, modelRevision]);
}

function verdictOf(score: AgentFeedbackPrecision): Verdict {
  if (score.accepted === 1) return 'accepted';
  if (score.rejected === 1) return 'rejected';
  return 'undetermined';
}

function assertValidTenantId(tenantId: unknown): asserts tenantId is string {
  if (typeof tenantId !== 'string' || tenantId.trim().length === 0 || tenantId.length > 200) {
    throw new FeedbackAlertError('tenant');
  }
}

function assertValidOptions(options: AcceptanceDropOptions): void {
  if (
    options === null ||
    typeof options !== 'object' ||
    !Number.isFinite(options.tolerance) ||
    options.tolerance < 0 ||
    options.tolerance > 1 ||
    !Number.isSafeInteger(options.minimumDecisions) ||
    options.minimumDecisions < 1
  ) {
    throw new FeedbackAlertError('options');
  }
}

function snapshotRecord(input: unknown): unknown {
  return input !== null && typeof input === 'object' ? { ...input } : input;
}

/**
 * Connect `scoreFeedbackPrecisionSeries` to `acceptanceDrop` for two observation
 * boundaries inside one caller-authorized tenant. Groups are keyed by the full
 * `(agentId, preset, provider, model, modelRevision)` identity and only complete
 * identities can emit candidates. Affected finding IDs are derived by re-scoring
 * each finding in the group at both boundaries using `scoreFeedbackPrecision`, so
 * timing, redelivery, user-only, reopen, and reversal rules stay identical.
 *
 * Offline computation only: does not configure thresholds, fetch production
 * feedback, or deliver notifications.
 */
export function detectFeedbackAcceptanceDrops(request: FeedbackAlertRequest): FeedbackAlertResult {
  if (request === null || typeof request !== 'object') {
    throw new FeedbackAlertError('request');
  }
  const tenantId = request.tenantId;
  const findings = request.findings;
  const signals = request.signals;
  const runs = request.runs;
  const inputBoundaries = request.boundaries;
  const inputOptions = request.options;
  assertValidTenantId(tenantId);
  if (!Array.isArray(inputBoundaries) || inputBoundaries.length !== 2) {
    throw new FeedbackAlertError('boundaries');
  }
  if (!Array.isArray(findings) || !Array.isArray(signals) || !Array.isArray(runs)) {
    throw new FeedbackAlertError('request');
  }
  const boundaries: [string, string] = [inputBoundaries[0]!, inputBoundaries[1]!];
  const options: AcceptanceDropOptions = {
    tolerance: inputOptions?.tolerance,
    minimumDecisions: inputOptions?.minimumDecisions,
  };
  assertValidOptions(options);

  // Enforce tenant boundary before passing any record into the scorer.
  const cleanFindings: FeedbackSeriesFinding[] = findings.map((finding) => {
    if (finding === null || typeof finding !== 'object') {
      throw new FeedbackAlertError('tenant_mismatch');
    }
    const findingTenantId = finding.tenantId;
    if (findingTenantId !== tenantId) throw new FeedbackAlertError('tenant_mismatch');
    const findingId = finding.findingId;
    const reviewRunId = finding.reviewRunId;
    const agentId = finding.agentId;
    const inputProvenance = finding.modelProvenance;
    const modelProvenance =
      inputProvenance === null || inputProvenance === undefined
        ? inputProvenance
        : {
            reviewRunId: inputProvenance.reviewRunId,
            provider: inputProvenance.provider,
            model: inputProvenance.model,
            modelRevision: inputProvenance.modelRevision,
          };
    return {
      findingId,
      reviewRunId,
      agentId,
      modelProvenance,
    };
  });
  const cleanRuns: FeedbackRunMetadata[] = runs.map((run) => {
    if (run === null || typeof run !== 'object') {
      throw new FeedbackAlertError('tenant_mismatch');
    }
    const runTenantId = run.tenantId;
    if (runTenantId !== tenantId) throw new FeedbackAlertError('tenant_mismatch');
    const reviewRunId = run.reviewRunId;
    const preset = run.preset;
    return {
      reviewRunId,
      preset,
    };
  });
  const cleanSignals = signals.map((input) => {
    const parsed = CapturedFeedbackSignalSchema.safeParse(snapshotRecord(input));
    if (!parsed.success) throw new FeedbackAlertError('signal');
    return parsed.data;
  });

  const series = scoreFeedbackPrecisionSeries(cleanFindings, cleanSignals, cleanRuns, boundaries);
  const [firstAt, secondAt] = boundaries.map(parseInstant).sort(compareInstants) as [
    Instant,
    Instant,
  ];
  const previousAsOf = series.length > 0 ? series[0]!.asOf : canonicalInstant(firstAt);
  const currentAsOf = series.length > 0 ? series[1]!.asOf : canonicalInstant(secondAt);

  if (series.length === 0) {
    return Object.freeze({
      tenantId,
      previousAsOf,
      currentAsOf,
      candidates: Object.freeze([]),
    });
  }

  const runPresets = new Map<string, string | null>();
  for (const run of cleanRuns) {
    runPresets.set(run.reviewRunId, run.preset ?? null);
  }

  const findingsByGroup = new Map<string, FeedbackFinding[]>();
  for (const finding of cleanFindings) {
    const provenance = finding.modelProvenance;
    const key = groupKey(
      finding.agentId,
      runPresets.get(finding.reviewRunId) ?? null,
      provenance?.provider ?? null,
      provenance?.model ?? null,
      provenance?.modelRevision ?? null,
    );
    let group = findingsByGroup.get(key);
    if (group === undefined) {
      group = [];
      findingsByGroup.set(key, group);
    }
    group.push({
      findingId: finding.findingId,
      reviewRunId: finding.reviewRunId,
      agentId: finding.agentId,
    });
  }

  const signalsByFinding = new Map<string, { signal: CapturedFeedbackSignal; at: Instant }[]>();
  for (const parsed of cleanSignals) {
    let list = signalsByFinding.get(parsed.findingId);
    if (list === undefined) {
      list = [];
      signalsByFinding.set(parsed.findingId, list);
    }
    list.push({ signal: parsed, at: parseInstant(parsed.occurredAt) });
  }

  const candidates: AcceptanceDropCandidate[] = [];
  for (let i = 0; i < series.length; i += 2) {
    const previous = series[i]!;
    const current = series[i + 1]!;
    if (acceptanceDrop(previous, current, [], options) === null) continue;

    const key = groupKey(
      previous.agentId,
      previous.preset,
      previous.provider,
      previous.model,
      previous.modelRevision,
    );
    const groupFindings = findingsByGroup.get(key) ?? [];
    const affectedFindingIds: string[] = [];

    for (const finding of groupFindings) {
      const findingSignals = signalsByFinding.get(finding.findingId) ?? [];
      const prevSignals = findingSignals
        .filter((item) => compareInstants(item.at, firstAt) <= 0)
        .map((item) => item.signal);
      const currSignals = findingSignals
        .filter((item) => compareInstants(item.at, secondAt) <= 0)
        .map((item) => item.signal);
      const prevVerdict = verdictOf(scoreFeedbackPrecision([finding], prevSignals)[0]!);
      const currVerdict = verdictOf(scoreFeedbackPrecision([finding], currSignals)[0]!);
      if (
        prevVerdict !== currVerdict &&
        (currVerdict === 'rejected' || prevVerdict === 'accepted')
      ) {
        affectedFindingIds.push(finding.findingId);
      }
    }

    const candidate = acceptanceDrop(previous, current, affectedFindingIds, options);
    if (candidate !== null) {
      candidates.push(
        Object.freeze({
          previous: Object.freeze({ ...candidate.previous }),
          current: Object.freeze({ ...candidate.current }),
          drop: candidate.drop,
          findingIds: Object.freeze([...candidate.findingIds]),
        }),
      );
    }
  }

  return Object.freeze({
    tenantId,
    previousAsOf,
    currentAsOf,
    candidates: Object.freeze(candidates),
  });
}
