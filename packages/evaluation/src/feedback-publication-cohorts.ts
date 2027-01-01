import { CapturedFeedbackSignalSchema } from '@ctr/core';
import {
  FeedbackPrecisionError,
  scoreFeedbackPrecisionSeries,
  type FeedbackPrecisionSeriesPoint,
  type FeedbackRunMetadata,
  type FeedbackSeriesFinding,
} from './feedback-precision.js';

/** A caller supplied observation of when a run became public. */
export interface FeedbackRunPublication {
  readonly reviewRunId: string;
  readonly publishedAt: string;
}

/** A caller supplied observation of when a finding became public. */
export interface FeedbackFindingPublication {
  readonly findingId: string;
  readonly publishedAt: string;
}

const LIMIT = 1_000_000;
const RFC3339 = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/;

interface Instant {
  readonly seconds: number;
  readonly fraction: string;
}

function instant(value: string): Instant {
  const match = RFC3339.exec(value)!;
  return {
    seconds: Date.parse(`${match[1]}${match[3]}`),
    fraction: (match[2] ?? '').replace(/0+$/, ''),
  };
}

function compare(a: Instant, b: Instant): number {
  if (a.seconds !== b.seconds) return a.seconds - b.seconds;
  const width = Math.max(a.fraction.length, b.fraction.length);
  const left = a.fraction.padEnd(width, '0');
  const right = b.fraction.padEnd(width, '0');
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Score changing historical cohorts from trusted offline publication observations.
 * A finding is eligible only after both its run and its own publication instant.
 */
export function scoreFeedbackPrecisionPublicationCohorts(
  findings: readonly FeedbackSeriesFinding[],
  signalInputs: readonly unknown[],
  runInputs: readonly FeedbackRunMetadata[],
  runPublicationInputs: readonly FeedbackRunPublication[],
  findingPublicationInputs: readonly FeedbackFindingPublication[],
  boundaries: readonly string[],
): FeedbackPrecisionSeriesPoint[] {
  if (
    findings.length > 100_000 ||
    signalInputs.length > 100_000 ||
    runInputs.length > 100_000 ||
    runPublicationInputs.length > 100_000 ||
    findingPublicationInputs.length > 100_000 ||
    boundaries.length > 100_000 ||
    (findings.length + signalInputs.length) * (boundaries.length + 1) > LIMIT
  ) {
    throw new FeedbackPrecisionError('too_many');
  }

  // Validate each full collection before any publication-based exclusion. Empty
  // boundaries make the scorer validate findings, signals, run metadata and all
  // signal attribution without doing a cohort score.
  scoreFeedbackPrecisionSeries(findings, signalInputs, runInputs, []);
  scoreFeedbackPrecisionSeries([], [], [], boundaries);

  const knownRuns = new Set([
    ...findings.map(({ reviewRunId }) => reviewRunId),
    ...runInputs.map(({ reviewRunId }) => reviewRunId),
  ]);
  const runPublications = publicationMap(
    runPublicationInputs,
    'reviewRunId',
    knownRuns,
    'run_publication',
    'unknown_run_publication',
  );
  const findingPublications = publicationMap(
    findingPublicationInputs,
    'findingId',
    new Set(findings.map(({ findingId }) => findingId)),
    'finding_publication',
    'unknown_finding_publication',
  );
  if (runPublications.size !== knownRuns.size) {
    throw new FeedbackPrecisionError('missing_run_publication');
  }
  if (findingPublications.size !== findings.length) {
    throw new FeedbackPrecisionError('missing_finding_publication');
  }

  const sortedBoundaries = boundaries
    .map((value) => ({ value, at: instant(value) }))
    .sort((a, b) => compare(a.at, b.at));
  const signalsByFinding = new Map<string, unknown[]>();
  for (const input of signalInputs) {
    if (
      typeof input === 'object' &&
      input !== null &&
      'findingId' in input &&
      typeof input.findingId === 'string'
    ) {
      const signals = signalsByFinding.get(input.findingId) ?? [];
      signals.push(input);
      signalsByFinding.set(input.findingId, signals);
    }
  }
  const runMetadata = new Map(runInputs.map((run) => [run.reviewRunId, run]));
  const output: { readonly row: FeedbackPrecisionSeriesPoint; readonly at: Instant }[] = [];
  for (const boundary of sortedBoundaries) {
    const cohort: FeedbackSeriesFinding[] = [];
    const signals: unknown[] = [];
    const cohortRuns = new Set<string>();
    for (const finding of findings) {
      const runAt = runPublications.get(finding.reviewRunId)!;
      const findingAt = findingPublications.get(finding.findingId)!;
      if (compare(runAt, boundary.at) > 0 || compare(findingAt, boundary.at) > 0) continue;
      cohort.push(finding);
      cohortRuns.add(finding.reviewRunId);
      signals.push(...(signalsByFinding.get(finding.findingId) ?? []));
    }
    const runs = [...cohortRuns]
      .map((reviewRunId) => runMetadata.get(reviewRunId))
      .filter((run): run is FeedbackRunMetadata => run !== undefined);
    output.push(
      ...scoreFeedbackPrecisionSeries(cohort, signals, runs, [boundary.value]).map((row) => ({
        row,
        at: boundary.at,
      })),
    );
  }
  output.sort((a, b) => {
    for (const key of ['agentId', 'preset', 'provider', 'model', 'modelRevision'] as const) {
      const left = a.row[key];
      const right = b.row[key];
      if (left === right) continue;
      if (left === null) return -1;
      if (right === null) return 1;
      if (left < right) return -1;
      if (left > right) return 1;
    }
    return compare(a.at, b.at);
  });
  return output.map(({ row }) => row);
}

function publicationMap<T extends 'reviewRunId' | 'findingId'>(
  inputs: readonly (Record<T, string> & { readonly publishedAt: string })[],
  identityKey: T,
  known: ReadonlySet<string>,
  invalidReason: string,
  unknownReason: string,
): Map<string, Instant> {
  const result = new Map<string, Instant>();
  for (const input of inputs) {
    if (
      input === null ||
      typeof input !== 'object' ||
      !CapturedFeedbackSignalSchema.shape.occurredAt.safeParse(input.publishedAt).success
    ) {
      throw new FeedbackPrecisionError(invalidReason);
    }
    const identity = input[identityKey];
    if (typeof identity !== 'string' || identity.length === 0) {
      throw new FeedbackPrecisionError(invalidReason);
    }
    if (!known.has(identity)) throw new FeedbackPrecisionError(unknownReason);
    if (result.has(identity))
      throw new FeedbackPrecisionError(`duplicate_${identityKey}_publication`);
    result.set(identity, instant(input.publishedAt));
  }
  return result;
}
