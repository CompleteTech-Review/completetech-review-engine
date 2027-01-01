import { CapturedFeedbackSignalSchema, type CapturedFeedbackSignal } from '@ctr/core';
import {
  acceptanceDrop,
  type AcceptanceDropCandidate,
  type AcceptanceDropOptions,
} from './acceptance-drop.js';
import {
  FeedbackAlertError,
  type FeedbackAlertFinding,
  type FeedbackAlertResult,
  type FeedbackAlertRun,
} from './feedback-alerts.js';
import {
  scoreFeedbackPrecision,
  type AgentFeedbackPrecision,
  type FeedbackFinding,
  type FeedbackPrecisionSeriesPoint,
  type FeedbackRunMetadata,
  type FeedbackSeriesFinding,
} from './feedback-precision.js';
import {
  scoreFeedbackPrecisionPublicationCohorts,
  type FeedbackFindingPublication,
  type FeedbackRunPublication,
} from './feedback-publication-cohorts.js';

export interface PublicationAwareDropRequest {
  /** Caller-authorized tenant scope. Every finding and run must belong to this tenant. */
  readonly tenantId: string;
  readonly findings: readonly FeedbackAlertFinding[];
  readonly signals: readonly unknown[];
  readonly runs: readonly FeedbackAlertRun[];
  /** Trusted run publication observations for every referenced or supplied run. */
  readonly runPublications: readonly FeedbackRunPublication[];
  /** Trusted finding publication observations for every supplied finding. */
  readonly findingPublications: readonly FeedbackFindingPublication[];
  /** Exactly two distinct RFC 3339 observation boundaries (order-independent). */
  readonly boundaries: readonly [string, string];
  readonly options: AcceptanceDropOptions;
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

function snapshotRunPublication(input: FeedbackRunPublication): FeedbackRunPublication {
  if (input === null || typeof input !== 'object') {
    throw new FeedbackAlertError('run_publication');
  }
  return {
    reviewRunId: input.reviewRunId,
    publishedAt: input.publishedAt,
  };
}

function snapshotFindingPublication(input: FeedbackFindingPublication): FeedbackFindingPublication {
  if (input === null || typeof input !== 'object') {
    throw new FeedbackAlertError('finding_publication');
  }
  return {
    findingId: input.findingId,
    publishedAt: input.publishedAt,
  };
}

/**
 * Connect `scoreFeedbackPrecisionPublicationCohorts` to `acceptanceDrop` for two
 * observation boundaries inside one caller-authorized tenant. Groups are paired by
 * the full `(agentId, preset, provider, model, modelRevision)` identity and only
 * complete identities with both prior and current observations can emit candidates.
 *
 * Affected finding IDs are derived from findings eligible at the current boundary:
 * findings already visible at the prior boundary use the same downward verdict
 * transition rule as `detectFeedbackAcceptanceDrops`, while newly visible findings
 * are included when their current verdict is `rejected`. Unpublished and unchanged
 * findings are excluded.
 *
 * Offline computation only: does not choose thresholds, read production data,
 * deliver notifications, or export a public package API.
 */
export function detectPublicationAwareAcceptanceDrops(
  request: PublicationAwareDropRequest,
): FeedbackAlertResult {
  if (request === null || typeof request !== 'object') {
    throw new FeedbackAlertError('request');
  }
  const tenantId = request.tenantId;
  const findings = request.findings;
  const signals = request.signals;
  const runs = request.runs;
  const runPublications = request.runPublications;
  const findingPublications = request.findingPublications;
  const inputBoundaries = request.boundaries;
  const inputOptions = request.options;

  assertValidTenantId(tenantId);
  if (!Array.isArray(inputBoundaries) || inputBoundaries.length !== 2) {
    throw new FeedbackAlertError('boundaries');
  }
  if (
    !Array.isArray(findings) ||
    !Array.isArray(signals) ||
    !Array.isArray(runs) ||
    !Array.isArray(runPublications) ||
    !Array.isArray(findingPublications)
  ) {
    throw new FeedbackAlertError('request');
  }
  const boundaries: [string, string] = [inputBoundaries[0]!, inputBoundaries[1]!];
  const options: AcceptanceDropOptions = {
    tolerance: inputOptions?.tolerance,
    minimumDecisions: inputOptions?.minimumDecisions,
  };
  assertValidOptions(options);

  // Enforce tenant boundary before passing any record into the cohort scorer.
  const cleanFindings: FeedbackSeriesFinding[] = findings.map((finding) => {
    if (finding === null || typeof finding !== 'object') {
      throw new FeedbackAlertError('tenant_mismatch');
    }
    if (finding.tenantId !== tenantId) throw new FeedbackAlertError('tenant_mismatch');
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
      findingId: finding.findingId,
      reviewRunId: finding.reviewRunId,
      agentId: finding.agentId,
      modelProvenance,
    };
  });
  const cleanRuns: FeedbackRunMetadata[] = runs.map((run) => {
    if (run === null || typeof run !== 'object') {
      throw new FeedbackAlertError('tenant_mismatch');
    }
    if (run.tenantId !== tenantId) throw new FeedbackAlertError('tenant_mismatch');
    return {
      reviewRunId: run.reviewRunId,
      preset: run.preset,
    };
  });
  const cleanSignals = signals.map((input) => {
    const parsed = CapturedFeedbackSignalSchema.safeParse(snapshotRecord(input));
    if (!parsed.success) throw new FeedbackAlertError('signal');
    return parsed.data;
  });
  const cleanRunPublications = runPublications.map(snapshotRunPublication);
  const cleanFindingPublications = findingPublications.map(snapshotFindingPublication);

  const series = scoreFeedbackPrecisionPublicationCohorts(
    cleanFindings,
    cleanSignals,
    cleanRuns,
    cleanRunPublications,
    cleanFindingPublications,
    boundaries,
  );
  const [firstAt, secondAt] = boundaries.map(parseInstant).sort(compareInstants) as [
    Instant,
    Instant,
  ];
  const previousAsOf = canonicalInstant(firstAt);
  const currentAsOf = canonicalInstant(secondAt);

  if (series.length === 0) {
    return Object.freeze({
      tenantId,
      previousAsOf,
      currentAsOf,
      candidates: Object.freeze([]),
    });
  }

  // Pair points explicitly by full (agentId, preset, provider, model, modelRevision) key
  // because a group may be absent at the prior boundary when all its records publish late.
  const pairs = new Map<
    string,
    { previous: FeedbackPrecisionSeriesPoint | null; current: FeedbackPrecisionSeriesPoint | null }
  >();
  for (const point of series) {
    const key = groupKey(
      point.agentId,
      point.preset,
      point.provider,
      point.model,
      point.modelRevision,
    );
    let pair = pairs.get(key);
    if (pair === undefined) {
      pair = { previous: null, current: null };
      pairs.set(key, pair);
    }
    if (point.asOf === previousAsOf) {
      pair.previous = point;
    } else if (point.asOf === currentAsOf) {
      pair.current = point;
    }
  }

  const runPublishedAt = new Map<string, Instant>();
  for (const pub of cleanRunPublications) {
    runPublishedAt.set(pub.reviewRunId, parseInstant(pub.publishedAt));
  }
  const findingPublishedAt = new Map<string, Instant>();
  for (const pub of cleanFindingPublications) {
    findingPublishedAt.set(pub.findingId, parseInstant(pub.publishedAt));
  }
  const isEligibleAt = (finding: FeedbackFinding, boundary: Instant): boolean => {
    const runAt = runPublishedAt.get(finding.reviewRunId);
    const findingAt = findingPublishedAt.get(finding.findingId);
    return (
      runAt !== undefined &&
      findingAt !== undefined &&
      compareInstants(runAt, boundary) <= 0 &&
      compareInstants(findingAt, boundary) <= 0
    );
  };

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
  for (const [key, { previous, current }] of pairs) {
    if (acceptanceDrop(previous, current, [], options) === null) continue;

    const groupFindings = findingsByGroup.get(key) ?? [];
    const affectedFindingIds: string[] = [];

    for (const finding of groupFindings) {
      if (!isEligibleAt(finding, secondAt)) continue;
      const findingSignals = signalsByFinding.get(finding.findingId) ?? [];
      const currSignals = findingSignals
        .filter((item) => compareInstants(item.at, secondAt) <= 0)
        .map((item) => item.signal);
      const currVerdict = verdictOf(scoreFeedbackPrecision([finding], currSignals)[0]!);

      let prevVerdict: Verdict = 'undetermined';
      if (isEligibleAt(finding, firstAt)) {
        const prevSignals = findingSignals
          .filter((item) => compareInstants(item.at, firstAt) <= 0)
          .map((item) => item.signal);
        prevVerdict = verdictOf(scoreFeedbackPrecision([finding], prevSignals)[0]!);
      }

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
